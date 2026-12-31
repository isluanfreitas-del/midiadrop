import asyncio
import base64
import mimetypes
import os
import re
import shutil
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote

import yt_dlp
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DOWNLOAD_ROOT = Path(tempfile.gettempdir()) / "midiadrop_downloads"
DOWNLOAD_ROOT.mkdir(parents=True, exist_ok=True)

JOB_TTL_SECONDS = int(os.getenv("JOB_TTL_SECONDS", "900"))  # 15 minutes
APP_PASSWORD = os.getenv("APP_PASSWORD", "").strip()
COOKIES_PATH: Optional[Path] = None


def resolve_ffmpeg_location() -> Optional[str]:
    """Return path to system ffmpeg or bundled imageio-ffmpeg binary."""
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return str(Path(system_ffmpeg).parent)
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return exe
    except Exception:
        pass
    return None


def setup_cookies_file() -> Optional[Path]:
    """Support optional cookies.txt via Render Secret Files, env vars, or local file."""
    b64_val = os.getenv("COOKIES_TXT_B64", "").strip()
    if b64_val:
        target = DOWNLOAD_ROOT / "cookies.txt"
        try:
            target.write_bytes(base64.b64decode(b64_val))
            return target
        except Exception:
            return None
    raw_val = os.getenv("COOKIES_TXT", "").strip()
    if raw_val:
        target = DOWNLOAD_ROOT / "cookies.txt"
        try:
            target.write_text(raw_val, encoding="utf-8")
            return target
        except Exception:
            return None
    env_path = os.getenv("COOKIES_TXT_PATH", "").strip()
    if env_path and Path(env_path).exists():
        return Path(env_path)
    for candidate in (Path("/etc/secrets/cookies.txt"), BASE_DIR.parent / "cookies.txt"):
        if candidate.exists():
            # Copy into writable temp dir because Render mounts /etc/secrets as read-only
            # and yt-dlp writes updated cookies back to the cookiefile on close.
            target = DOWNLOAD_ROOT / "cookies.txt"
            try:
                shutil.copyfile(candidate, target)
                return target
            except Exception:
                return candidate
    return None


FFMPEG_LOCATION = resolve_ffmpeg_location()
COOKIES_PATH = setup_cookies_file()

app = FastAPI(title="MidiaDrop API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# In-memory job store protected by a lock
jobs_lock = threading.Lock()
jobs: dict[str, dict[str, Any]] = {}


class InfoRequest(BaseModel):
    url: str = Field(..., min_length=5)


class CreateJobRequest(BaseModel):
    url: str = Field(..., min_length=5)
    media_type: str = Field("mp4", pattern="^(mp4|mp3)$")
    quality: str = Field("best")  # e.g. "best", "2160", "1080", "720", "480", "360", "320", "192", "128"


def check_auth(request: Request, token: Optional[str] = None) -> None:
    if not APP_PASSWORD:
        return
    header_token = request.headers.get("X-App-Token", "").strip()
    provided = (token or header_token).strip()
    if provided != APP_PASSWORD:
        raise HTTPException(status_code=401, detail="Senha de acesso inválida.")


def detect_platform(url: str) -> str:
    lower = url.lower()
    if any(d in lower for d in ("youtube.com", "youtu.be", "music.youtube.com")):
        return "youtube"
    if any(d in lower for d in ("tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "douyin.com")):
        return "tiktok"
    if any(d in lower for d in ("instagram.com", "instagr.am")):
        return "instagram"
    return "other"


def extract_clean_url(raw: str) -> str:
    match = re.search(r"https?://[^\s\"'<>]+", raw.strip())
    if not match:
        raise HTTPException(status_code=400, detail="Envie um link válido começando com http:// ou https://.")
    return match.group(0)


def sanitize_filename(name: str, fallback: str = "video") -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", name or "").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        return fallback
    return cleaned[:90].strip()


def base_ydl_opts() -> dict[str, Any]:
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "nocheckcertificate": True,
        "geo_bypass": True,
        "socket_timeout": 25,
        "retries": 3,
        "js_runtimes": {"deno": {"path": None}, "node": {"path": None}},
        "remote_components": ["ejs:github"],
    }
    if FFMPEG_LOCATION:
        opts["ffmpeg_location"] = FFMPEG_LOCATION
    if COOKIES_PATH and COOKIES_PATH.exists():
        opts["cookiefile"] = str(COOKIES_PATH)
    return opts


def friendly_ytdlp_error(exc: Exception) -> str:
    msg = str(exc)
    if "Sign in to confirm" in msg:
        return (
            "O YouTube bloqueou o IP do servidor na nuvem pedindo autenticação. "
            "Adicione um Secret File 'cookies.txt' no Render para liberar o YouTube."
        )
    if "Private video" in msg:
        return "Este vídeo é privado e não pode ser baixado sem autenticação."
    if "Video unavailable" in msg:
        return "Vídeo indisponível ou removido."
    return f"Não consegui processar este link. ({msg[:180]})"


def format_duration(seconds: Any) -> str:
    if not seconds:
        return ""
    try:
        total = int(float(seconds))
    except Exception:
        return ""
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m}:{s:02d}"


def build_video_format_selector(quality: str, has_ffmpeg: bool) -> str:
    """
    Build a yt-dlp format selector that prioritizes iPhone-friendly H.264 (avc1) + AAC (mp4a)
    inside MP4 so saved videos play natively in iOS Photos without black screens or errors.
    """
    if quality == "best" or not quality.isdigit():
        if has_ffmpeg:
            return (
                "bestvideo[vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/"
                "bestvideo[ext=mp4]+bestaudio[ext=m4a]/"
                "best[ext=mp4]/bestvideo+bestaudio/best"
            )
        return "best[ext=mp4]/best"

    h = int(quality)
    if has_ffmpeg:
        return (
            f"bestvideo[height<={h}][vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a][ext=m4a]/"
            f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
            f"bestvideo[height<={h}]+bestaudio/"
            f"best[height<={h}][ext=mp4]/best[height<={h}]/best"
        )
    return f"best[height<={h}][ext=mp4]/best[height<={h}]/best"


def extract_media_info(url: str) -> dict[str, Any]:
    opts = base_ydl_opts()
    opts["skip_download"] = True

    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
        if not info:
            raise RuntimeError("Não foi possível obter informações deste link.")
        if "entries" in info and info["entries"]:
            info = next((e for e in info["entries"] if e), info["entries"][0])

    platform = detect_platform(url)
    formats = info.get("formats") or []

    # Collect available heights and best estimated filesize per height
    height_map: dict[int, dict[str, Any]] = {}
    best_audio_size = 0
    for f in formats:
        vcodec = f.get("vcodec") or "none"
        acodec = f.get("acodec") or "none"
        size = f.get("filesize") or f.get("filesize_approx") or 0
        if vcodec == "none" and acodec != "none":
            if size > best_audio_size:
                best_audio_size = size
            continue
        height = f.get("height")
        if not height or not isinstance(height, int) or height < 144:
            continue
        # Normalize common heights (e.g., 1080, 720, 480, 360)
        is_progressive = acodec != "none"
        est_size = size if is_progressive else (size + best_audio_size if size else 0)
        ext = f.get("ext") or ""
        vcodec_pref = 2 if vcodec.startswith("avc1") else (1 if ext == "mp4" else 0)

        prev = height_map.get(height)
        if not prev or vcodec_pref > prev["pref"] or (vcodec_pref == prev["pref"] and est_size > prev["filesize"]):
            height_map[height] = {
                "height": height,
                "filesize": est_size,
                "pref": vcodec_pref,
            }

    sorted_heights = sorted(height_map.keys(), reverse=True)
    quality_labels = {
        2160: "2160p (4K)",
        1440: "1440p (2K)",
        1080: "1080p Full HD",
        720: "720p HD",
        540: "540p",
        480: "480p",
        360: "360p",
        240: "240p",
    }

    video_qualities: list[dict[str, Any]] = [
        {
            "id": "best",
            "label": "Melhor disponível",
            "height": sorted_heights[0] if sorted_heights else None,
            "filesize": height_map[sorted_heights[0]]["filesize"] if sorted_heights else None,
        }
    ]
    seen_buckets = set()
    for h in sorted_heights:
        # Avoid duplicate near-identical heights (e.g. 1080 and 1078)
        bucket = round(h / 20) * 20
        if bucket in seen_buckets:
            continue
        seen_buckets.add(bucket)
        label = quality_labels.get(h, f"{h}p")
        video_qualities.append(
            {
                "id": str(h),
                "label": label,
                "height": h,
                "filesize": height_map[h]["filesize"] or None,
            }
        )
        if len(video_qualities) >= 7:
            break

    audio_qualities = [
        {"id": "320", "label": "320 kbps (Alta)"},
        {"id": "192", "label": "192 kbps (Padrão)"},
        {"id": "128", "label": "128 kbps (Leve)"},
    ]

    return {
        "platform": platform,
        "title": info.get("title") or "Vídeo sem título",
        "uploader": info.get("uploader") or info.get("channel") or info.get("creator") or "",
        "duration": info.get("duration"),
        "duration_text": format_duration(info.get("duration")),
        "thumbnail": info.get("thumbnail") or "",
        "webpage_url": info.get("webpage_url") or url,
        "video_qualities": video_qualities,
        "audio_qualities": audio_qualities,
        "ffmpeg_available": bool(FFMPEG_LOCATION),
    }


def download_media_sync(
    url: str,
    media_type: str,
    quality: str,
    out_dir: Path,
    progress_cb=None,
) -> tuple[Path, str, str]:
    """Download video (MP4) or audio (MP3) into out_dir and return (file_path, download_name, mime_type)."""
    has_ffmpeg = bool(FFMPEG_LOCATION)
    opts = base_ydl_opts()
    opts["outtmpl"] = str(out_dir / "media.%(ext)s")

    if progress_cb:
        def hook(d: dict[str, Any]):
            status = d.get("status")
            if status == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                downloaded = d.get("downloaded_bytes") or 0
                pct = int((downloaded / total) * 100) if total else 0
                pct = max(0, min(99, pct))
                progress_cb("downloading", pct, d.get("_speed_str", "").strip())
            elif status == "finished":
                progress_cb("processing", 99, "")

        opts["progress_hooks"] = [hook]

    if media_type == "mp3":
        if not has_ffmpeg:
            raise RuntimeError("FFmpeg não disponível no servidor para converter para MP3.")
        bitrate = quality if quality in ("320", "192", "128") else "192"
        opts["format"] = "bestaudio/best"
        opts["postprocessors"] = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": bitrate,
            }
        ]
    else:
        opts["format"] = build_video_format_selector(quality, has_ffmpeg)
        if has_ffmpeg:
            opts["merge_output_format"] = "mp4"
            # Fast remux / ensure faststart for iPhone playback
            opts["postprocessor_args"] = {"Merger": ["-movflags", "+faststart"]}

    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        if "entries" in info and info["entries"]:
            info = next((e for e in info["entries"] if e), info["entries"][0])

    # Find produced file
    candidates = [p for p in out_dir.iterdir() if p.is_file() and not p.name.endswith(".part")]
    if not candidates:
        raise RuntimeError("Arquivo baixado não foi encontrado após o processamento.")
    # Prefer expected extension
    target_ext = ".mp3" if media_type == "mp3" else ".mp4"
    file_path = next((p for p in candidates if p.suffix.lower() == target_ext), candidates[0])

    title = sanitize_filename(info.get("title") or "midiadrop", fallback="midiadrop")
    final_ext = file_path.suffix.lower() or target_ext
    download_name = f"{title}{final_ext}"
    mime_type = (
        "audio/mpeg"
        if final_ext == ".mp3"
        else ("video/mp4" if final_ext == ".mp4" else (mimetypes.guess_type(download_name)[0] or "application/octet-stream"))
    )
    return file_path, download_name, mime_type


def cleanup_old_jobs() -> None:
    now = time.time()
    expired_dirs: list[Path] = []
    with jobs_lock:
        expired_ids = [
            jid
            for jid, data in jobs.items()
            if now - data.get("created_at", now) > JOB_TTL_SECONDS
            and data.get("status") in ("ready", "error")
        ]
        for jid in expired_ids:
            job_dir = jobs[jid].get("dir")
            if job_dir:
                expired_dirs.append(Path(job_dir))
            del jobs[jid]
    for d in expired_dirs:
        shutil.rmtree(d, ignore_errors=True)


def run_download_job(job_id: str, url: str, media_type: str, quality: str, job_dir: Path) -> None:
    def on_progress(status: str, percent: int, speed: str):
        with jobs_lock:
            if job_id in jobs:
                jobs[job_id]["status"] = status
                jobs[job_id]["percent"] = percent
                jobs[job_id]["speed"] = speed

    try:
        file_path, download_name, mime_type = download_media_sync(
            url=url,
            media_type=media_type,
            quality=quality,
            out_dir=job_dir,
            progress_cb=on_progress,
        )
        size = file_path.stat().st_size
        with jobs_lock:
            if job_id in jobs:
                jobs[job_id].update(
                    {
                        "status": "ready",
                        "percent": 100,
                        "file_path": str(file_path),
                        "filename": download_name,
                        "mime_type": mime_type,
                        "filesize": size,
                        "error": None,
                    }
                )
    except Exception as exc:
        msg = friendly_ytdlp_error(exc)
        with jobs_lock:
            if job_id in jobs:
                jobs[job_id].update({"status": "error", "error": msg})


# ---------------- ROUTES ----------------


@app.get("/")
async def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/manifest.json")
async def manifest():
    return FileResponse(STATIC_DIR / "manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
async def service_worker():
    return FileResponse(STATIC_DIR / "sw.js", media_type="application/javascript")


@app.get("/api/health")
async def health():
    return {
        "ok": True,
        "yt_dlp_version": yt_dlp.version.__version__,
        "ffmpeg_available": bool(FFMPEG_LOCATION),
        "auth_required": bool(APP_PASSWORD),
        "cookies_loaded": bool(COOKIES_PATH and COOKIES_PATH.exists()),
    }


@app.post("/api/info")
async def api_info(payload: InfoRequest, request: Request):
    check_auth(request)
    clean_url = extract_clean_url(payload.url)
    try:
        data = await asyncio.to_thread(extract_media_info, clean_url)
        return JSONResponse(data)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=friendly_ytdlp_error(exc))


@app.post("/api/jobs")
async def api_create_job(payload: CreateJobRequest, request: Request):
    check_auth(request)
    cleanup_old_jobs()
    clean_url = extract_clean_url(payload.url)
    job_id = uuid.uuid4().hex[:12]
    job_dir = DOWNLOAD_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    with jobs_lock:
        jobs[job_id] = {
            "id": job_id,
            "url": clean_url,
            "platform": detect_platform(clean_url),
            "media_type": payload.media_type,
            "quality": payload.quality,
            "status": "queued",
            "percent": 0,
            "speed": "",
            "filename": None,
            "mime_type": None,
            "filesize": None,
            "file_path": None,
            "error": None,
            "dir": str(job_dir),
            "created_at": time.time(),
        }

    thread = threading.Thread(
        target=run_download_job,
        args=(job_id, clean_url, payload.media_type, payload.quality, job_dir),
        daemon=True,
    )
    thread.start()

    return {"job_id": job_id, "status": "queued"}


@app.get("/api/jobs/{job_id}")
async def api_get_job(job_id: str, request: Request):
    check_auth(request)
    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Download expirado ou não encontrado.")
        return {
            "id": job["id"],
            "platform": job["platform"],
            "status": job["status"],
            "percent": job["percent"],
            "speed": job["speed"],
            "filename": job["filename"],
            "mime_type": job["mime_type"],
            "filesize": job["filesize"],
            "error": job["error"],
            "download_url": f"/api/jobs/{job_id}/file" if job["status"] == "ready" else None,
        }


@app.get("/api/jobs/{job_id}/file")
async def api_download_job_file(job_id: str, request: Request, token: Optional[str] = Query(None)):
    check_auth(request, token=token)
    with jobs_lock:
        job = jobs.get(job_id)
        if not job or job["status"] != "ready" or not job.get("file_path"):
            raise HTTPException(status_code=404, detail="Arquivo ainda não está pronto ou já expirou.")
        file_path = Path(job["file_path"])
        filename = job["filename"] or "midiadrop.mp4"
        mime_type = job["mime_type"] or "application/octet-stream"

    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Arquivo temporário removido.")

    ascii_fallback = re.sub(r"[^\x20-\x7E]", "_", filename)
    headers = {
        "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{quote(filename)}",
        "Cache-Control": "no-store",
    }
    return FileResponse(path=file_path, media_type=mime_type, headers=headers)


@app.get("/api/shortcut")
async def api_shortcut(
    request: Request,
    url: str = Query(..., description="URL do YouTube, TikTok ou Instagram"),
    type: str = Query("mp4", pattern="^(mp4|mp3)$"),
    quality: str = Query("best"),
    token: Optional[str] = Query(None),
):
    """
    Endpoint direto pensado para o app Atalhos (Shortcuts) do iPhone!
    Recebe o link via Compartilhar, detecta automaticamente YouTube/TikTok/Instagram,
    baixa em MP4 compatível com o Rolo da Câmera (ou MP3) e devolve o arquivo pronto.
    """
    check_auth(request, token=token)
    cleanup_old_jobs()
    clean_url = extract_clean_url(url)
    job_id = "sc_" + uuid.uuid4().hex[:10]
    job_dir = DOWNLOAD_ROOT / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    try:
        file_path, download_name, mime_type = await asyncio.to_thread(
            download_media_sync,
            clean_url,
            type,
            quality,
            job_dir,
            None,
        )
    except Exception as exc:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail=f"Erro ao baixar: {str(exc)[:180]}")

    # Track for TTL cleanup after response finishes
    with jobs_lock:
        jobs[job_id] = {
            "id": job_id,
            "status": "ready",
            "dir": str(job_dir),
            "created_at": time.time(),
        }

    ascii_fallback = re.sub(r"[^\x20-\x7E]", "_", download_name)
    headers = {
        "Content-Disposition": f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{quote(download_name)}",
        "X-Platform": detect_platform(clean_url),
    }
    return FileResponse(path=file_path, media_type=mime_type, headers=headers)

(() => {
  const PLATFORM_CONFIG = {
    youtube: {
      name: "YouTube",
      hint: "Cole um link do YouTube (vídeo, live ou Shorts)",
      placeholder: "Toque aqui para colar link do YouTube...",
    },
    tiktok: {
      name: "TikTok",
      hint: "Cole um link do TikTok (baixa sem marca d'água)",
      placeholder: "Toque aqui para colar link do TikTok...",
    },
    instagram: {
      name: "Instagram",
      hint: "Cole um link do Instagram (Reels, vídeo ou post)",
      placeholder: "Toque aqui para colar link do Instagram...",
    },
  };

  const state = {
    activeTab: "youtube",
    mediaInfo: null,
    selectedType: "mp4",
    selectedQuality: "best",
    currentJobId: null,
    currentJobMeta: null,
    pollTimer: null,
    autoPasting: false,
    token: localStorage.getItem("midiadrop_token") || "",
  };

  // Elements
  const $ = (id) => document.getElementById(id);
  const tabButtons = document.querySelectorAll(".tab-btn");
  const fmtButtons = document.querySelectorAll(".fmt-btn");
  const platformHint = $("platformHint");
  const urlInput = $("urlInput");
  const btnClear = $("btnClear");
  const btnPaste = $("btnPaste");
  const btnAnalyze = $("btnAnalyze");
  const directModeToggle = $("directModeToggle");
  const statusToast = $("statusToast");

  const mediaCard = $("mediaCard");
  const mediaThumb = $("mediaThumb");
  const mediaDuration = $("mediaDuration");
  const mediaPlatformBadge = $("mediaPlatformBadge");
  const mediaTitle = $("mediaTitle");
  const mediaUploader = $("mediaUploader");
  const qualityList = $("qualityList");
  const btnStartDownload = $("btnStartDownload");

  const progressCard = $("progressCard");
  const progressLabel = $("progressLabel");
  const progressSub = $("progressSub");
  const progressPercent = $("progressPercent");
  const progressBar = $("progressBar");
  const readyActions = $("readyActions");
  const readyFileInfo = $("readyFileInfo");
  const btnSaveGallery = $("btnSaveGallery");
  const btnDirectFile = $("btnDirectFile");

  const historySection = $("historySection");
  const historyList = $("historyList");
  const btnClearHistory = $("btnClearHistory");

  const shortcutModal = $("shortcutModal");
  const btnShortcutModal = $("btnShortcutModal");
  const btnCloseModal = $("btnCloseModal");
  const shortcutApiUrl = $("shortcutApiUrl");
  const shortcutUrlExample = $("shortcutUrlExample");
  const btnCopyEndpoint = $("btnCopyEndpoint");

  const authModal = $("authModal");
  const authPasswordInput = $("authPasswordInput");
  const btnAuthSubmit = $("btnAuthSubmit");
  const authError = $("authError");

  // Restore saved direct mode preference
  directModeToggle.checked = localStorage.getItem("midiadrop_direct") === "1";

  function apiHeaders() {
    const h = { "Content-Type": "application/json" };
    if (state.token) h["X-App-Token"] = state.token;
    return h;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(val >= 100 ? 0 : 1)} ${units[idx]}`;
  }

  function detectPlatformFromUrl(url) {
    const lower = (url || "").toLowerCase();
    if (lower.includes("youtube.com") || lower.includes("youtu.be")) return "youtube";
    if (lower.includes("tiktok.com") || lower.includes("douyin.com")) return "tiktok";
    if (lower.includes("instagram.com") || lower.includes("instagr.am")) return "instagram";
    return null;
  }

  function extractUrl(text) {
    const m = (text || "").match(/https?:\/\/[^\s"'<>]+/i);
    return m ? m[0] : "";
  }

  function showToast(msg, kind = "") {
    if (!msg) {
      statusToast.classList.add("hidden");
      return;
    }
    statusToast.textContent = msg;
    statusToast.className = `inline-toast ${kind}`.trim();
  }

  function setTab(tab) {
    if (!PLATFORM_CONFIG[tab]) return;
    state.activeTab = tab;
    document.body.dataset.platform = tab;
    tabButtons.forEach((btn) => {
      const isActive = btn.dataset.tab === tab;
      btn.classList.toggle("active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
    });
    platformHint.textContent = PLATFORM_CONFIG[tab].hint;
    urlInput.placeholder = PLATFORM_CONFIG[tab].placeholder;
  }

  function updateClearButton() {
    btnClear.classList.toggle("hidden", !urlInput.value.trim());
  }

  function setAnalyzeLoading(loading) {
    btnAnalyze.disabled = loading;
    btnAnalyze.querySelector(".btn-text").textContent = loading
      ? "Analisando vídeo..."
      : directModeToggle.checked
      ? "Baixar Agora (MP4)"
      : "Buscar Qualidades";
    btnAnalyze.querySelector(".spinner").classList.toggle("hidden", !loading);
  }

  function renderQualities() {
    if (!state.mediaInfo) return;
    const list =
      state.selectedType === "mp3"
        ? state.mediaInfo.audio_qualities
        : state.mediaInfo.video_qualities;

    if (!list.some((q) => q.id === state.selectedQuality)) {
      state.selectedQuality = list[0]?.id || "best";
    }

    qualityList.innerHTML = "";
    list.forEach((q) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `quality-pill ${q.id === state.selectedQuality ? "active" : ""}`;
      const sizeText = q.filesize ? `~${formatBytes(q.filesize)}` : state.selectedType === "mp3" ? "Áudio MP3" : "MP4 iPhone";
      btn.innerHTML = `
        <span class="q-title">${escapeHtml(q.label)}</span>
        <span class="q-size">${escapeHtml(sizeText)}</span>
      `;
      btn.addEventListener("click", () => {
        state.selectedQuality = q.id;
        renderQualities();
      });
      qualityList.appendChild(btn);
    });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function showMediaInfo(info) {
    state.mediaInfo = info;
    if (info.platform && PLATFORM_CONFIG[info.platform]) {
      setTab(info.platform);
    }

    mediaThumb.src = info.thumbnail || "/static/icon.svg";
    if (info.duration_text) {
      mediaDuration.textContent = info.duration_text;
      mediaDuration.classList.remove("hidden");
    } else {
      mediaDuration.classList.add("hidden");
    }

    mediaPlatformBadge.textContent = PLATFORM_CONFIG[info.platform]?.name || "Vídeo";
    mediaTitle.textContent = info.title || "Sem título";
    mediaUploader.textContent = info.uploader || "";
    mediaCard.classList.remove("hidden");
    renderQualities();
  }

  async function analyzeUrl(rawInput, allowDirect = false) {
    const clean = extractUrl(rawInput || urlInput.value);
    if (!clean) {
      showToast("Cole um link válido do YouTube, TikTok ou Instagram.", "error");
      return;
    }

    urlInput.value = clean;
    updateClearButton();

    const detected = detectPlatformFromUrl(clean);
    if (detected && detected !== state.activeTab) {
      setTab(detected);
      showToast(`Link do ${PLATFORM_CONFIG[detected].name} detectado automaticamente.`, "success");
    } else {
      showToast("");
    }

    // If direct mode is active, jump straight into best MP4 download
    if (allowDirect && directModeToggle.checked) {
      mediaCard.classList.add("hidden");
      await startDownloadJob(clean, "mp4", "best", {
        title: clean,
        platform: detected || state.activeTab,
        thumbnail: "",
      });
      return;
    }

    setAnalyzeLoading(true);
    try {
      const res = await fetch("/api/info", {
        method: "POST",
        headers: apiHeaders(),
        body: JSON.stringify({ url: clean }),
      });

      if (res.status === 401) {
        authModal.classList.remove("hidden");
        return;
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Erro ao analisar o link.");
      }

      showMediaInfo(data);
      progressCard.classList.add("hidden");
    } catch (err) {
      showToast(err.message || "Falha ao analisar link.", "error");
    } finally {
      setAnalyzeLoading(false);
    }
  }

  async function startDownloadJob(url, mediaType, quality, metaOverride = null) {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }

    progressCard.classList.remove("hidden");
    readyActions.classList.add("hidden");
    progressLabel.textContent = "Iniciando download...";
    progressSub.textContent = mediaType === "mp3" ? "Extraindo áudio em MP3" : "Baixando vídeo compatível com iPhone";
    progressPercent.textContent = "0%";
    progressBar.style.width = "4%";
    btnStartDownload.disabled = true;

    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: apiHeaders(),
        body: JSON.stringify({ url, media_type: mediaType, quality }),
      });

      if (res.status === 401) {
        authModal.classList.remove("hidden");
        return;
      }

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Não foi possível iniciar o download.");
      }

      state.currentJobId = data.job_id;
      state.currentJobMeta = metaOverride || {
        title: state.mediaInfo?.title || "Vídeo",
        platform: state.mediaInfo?.platform || state.activeTab,
        thumbnail: state.mediaInfo?.thumbnail || "",
        url,
        mediaType,
        quality,
      };
      state.currentJobMeta.url = url;
      state.currentJobMeta.mediaType = mediaType;
      state.currentJobMeta.quality = quality;

      pollJob(data.job_id);
      state.pollTimer = setInterval(() => pollJob(data.job_id), 900);
    } catch (err) {
      btnStartDownload.disabled = false;
      progressLabel.textContent = "Erro no download";
      progressSub.textContent = err.message;
      showToast(err.message, "error");
    }
  }

  async function pollJob(jobId) {
    try {
      const res = await fetch(`/api/jobs/${jobId}`, { headers: apiHeaders() });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Erro ao consultar progresso.");
      }

      const pct = Math.max(0, Math.min(100, data.percent || 0));
      progressPercent.textContent = `${pct}%`;
      progressBar.style.width = `${Math.max(4, pct)}%`;

      if (data.status === "queued") {
        progressLabel.textContent = "Na fila...";
        progressSub.textContent = "Conectando ao servidor de mídia";
      } else if (data.status === "downloading") {
        progressLabel.textContent = "Baixando mídia...";
        progressSub.textContent = data.speed ? `Velocidade: ${data.speed}` : "Transferindo dados";
      } else if (data.status === "processing") {
        progressLabel.textContent = "Finalizando arquivo...";
        progressSub.textContent = "Otimizando compatibilidade (MP4/MP3)";
      } else if (data.status === "ready") {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        btnStartDownload.disabled = false;

        progressLabel.textContent = "Pronto para salvar!";
        progressSub.textContent = "Escolha como deseja guardar o arquivo";
        progressPercent.textContent = "100%";
        progressBar.style.width = "100%";

        const tokenSuffix = state.token ? `?token=${encodeURIComponent(state.token)}` : "";
        const fileUrl = `${data.download_url}${tokenSuffix}`;
        btnDirectFile.href = fileUrl;
        btnDirectFile.setAttribute("download", data.filename || "midiadrop.mp4");

        const sizeStr = formatBytes(data.filesize);
        readyFileInfo.textContent = `${data.filename}${sizeStr ? ` (${sizeStr})` : ""}`;
        readyActions.classList.remove("hidden");

        state.currentJobMeta.filename = data.filename;
        state.currentJobMeta.mimeType = data.mime_type;
        state.currentJobMeta.fileUrl = fileUrl;
        saveHistoryItem(state.currentJobMeta);

        // On desktop PC (where Web Share with files isn't supported), keep direct download front and center
        if (!navigator.canShare) {
          btnSaveGallery.classList.add("hidden");
        } else {
          btnSaveGallery.classList.remove("hidden");
        }
      } else if (data.status === "error") {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        btnStartDownload.disabled = false;
        progressLabel.textContent = "Falha no download";
        progressSub.textContent = data.error || "Erro desconhecido.";
        showToast(data.error || "Erro no download.", "error");
      }
    } catch (err) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
      btnStartDownload.disabled = false;
      progressLabel.textContent = "Erro de conexão";
      progressSub.textContent = err.message;
    }
  }

  // Save directly to iPhone Photos via native iOS Share Sheet (Web Share API Level 2)
  async function handleSaveToGallery() {
    const meta = state.currentJobMeta;
    if (!meta || !meta.fileUrl) return;

    const originalText = btnSaveGallery.querySelector("span").textContent;
    btnSaveGallery.disabled = true;
    btnSaveGallery.querySelector("span").textContent = "Preparando para Galeria...";

    try {
      const resp = await fetch(meta.fileUrl);
      if (!resp.ok) throw new Error("Arquivo expirado. Clique em preparar novamente.");
      const blob = await resp.blob();
      const file = new File([blob], meta.filename || "video.mp4", {
        type: meta.mimeType || blob.type || "video/mp4",
      });

      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: meta.title || "MidiaDrop",
        });
        showToast("Menu do iPhone aberto! Toque em 'Salvar Vídeo' para enviar às Fotos.", "success");
      } else {
        // Fallback to direct download
        btnDirectFile.click();
        showToast("Seu navegador não suporta envio direto à Galeria — iniciando download normal.", "");
      }
    } catch (err) {
      if (err && err.name !== "AbortError") {
        showToast(err.message || "Não foi possível abrir o menu de compartilhamento.", "error");
      }
    } finally {
      btnSaveGallery.disabled = false;
      btnSaveGallery.querySelector("span").textContent = originalText;
    }
  }

  // Clipboard auto-paste on tap/click or explicit button
  async function tryPasteFromClipboard(silentIfDenied = false) {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      if (!silentIfDenied) {
        showToast("Toque e segure no campo para colar o link.", "");
      }
      return;
    }
    if (state.autoPasting) return;
    state.autoPasting = true;
    try {
      const text = await navigator.clipboard.readText();
      const link = extractUrl(text);
      if (link) {
        urlInput.value = link;
        updateClearButton();
        await analyzeUrl(link, true);
      } else if (!silentIfDenied) {
        showToast("Nenhum link encontrado na área de transferência.", "");
      }
    } catch {
      if (!silentIfDenied) {
        showToast("Permita o acesso à área de transferência ou cole manualmente no campo.", "");
      }
    } finally {
      setTimeout(() => {
        state.autoPasting = false;
      }, 400);
    }
  }

  // History persistence
  function loadHistory() {
    try {
      return JSON.parse(localStorage.getItem("midiadrop_history") || "[]");
    } catch {
      return [];
    }
  }

  function saveHistoryItem(item) {
    const list = loadHistory().filter((x) => x.url !== item.url);
    list.unshift({
      url: item.url,
      title: item.title || item.filename || item.url,
      platform: item.platform || "other",
      thumbnail: item.thumbnail || "",
      mediaType: (item.mediaType || "mp4").toUpperCase(),
      quality: item.quality || "best",
      at: Date.now(),
    });
    localStorage.setItem("midiadrop_history", JSON.stringify(list.slice(0, 12)));
    renderHistory();
  }

  function renderHistory() {
    const list = loadHistory();
    if (!list.length) {
      historySection.classList.add("hidden");
      return;
    }
    historySection.classList.remove("hidden");
    historyList.innerHTML = "";
    list.forEach((item) => {
      const el = document.createElement("div");
      el.className = "history-item";
      const platName = PLATFORM_CONFIG[item.platform]?.name || "Mídia";
      el.innerHTML = `
        <img src="${escapeHtml(item.thumbnail || "/static/icon.svg")}" alt="" loading="lazy" />
        <div class="history-info">
          <div class="history-title">${escapeHtml(item.title)}</div>
          <div class="history-sub">${escapeHtml(platName)} &bull; ${escapeHtml(item.mediaType)}</div>
        </div>
      `;
      el.addEventListener("click", () => {
        urlInput.value = item.url;
        updateClearButton();
        analyzeUrl(item.url, false);
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
      historyList.appendChild(el);
    });
  }

  function refreshShortcutUrls() {
    const base = `${window.location.origin}/api/shortcut?url=`;
    const tokenPart = state.token ? `&token=${encodeURIComponent(state.token)}` : "";
    shortcutApiUrl.textContent = base;
    shortcutUrlExample.textContent = `${base}[Texto Codificado em URL]${tokenPart}`;
  }

  // Event listeners
  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => setTab(btn.dataset.tab));
  });

  fmtButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedType = btn.dataset.type;
      fmtButtons.forEach((b) => b.classList.toggle("active", b === btn));
      state.selectedQuality = state.selectedType === "mp3" ? "192" : "best";
      renderQualities();
    });
  });

  directModeToggle.addEventListener("change", () => {
    localStorage.setItem("midiadrop_direct", directModeToggle.checked ? "1" : "0");
    setAnalyzeLoading(false);
  });

  // Auto-paste when tapping an empty input bar!
  urlInput.addEventListener("click", () => {
    if (!urlInput.value.trim()) {
      tryPasteFromClipboard(true);
    }
  });

  urlInput.addEventListener("input", () => {
    updateClearButton();
    const detected = detectPlatformFromUrl(urlInput.value);
    if (detected && detected !== state.activeTab) {
      setTab(detected);
    }
  });

  urlInput.addEventListener("paste", (e) => {
    const pasted = (e.clipboardData || window.clipboardData)?.getData("text");
    const link = extractUrl(pasted);
    if (link) {
      setTimeout(() => analyzeUrl(link, true), 50);
    }
  });

  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      analyzeUrl(urlInput.value, true);
    }
  });

  btnPaste.addEventListener("click", () => tryPasteFromClipboard(false));

  btnClear.addEventListener("click", () => {
    urlInput.value = "";
    updateClearButton();
    mediaCard.classList.add("hidden");
    progressCard.classList.add("hidden");
    showToast("");
    urlInput.focus();
  });

  btnAnalyze.addEventListener("click", () => analyzeUrl(urlInput.value, true));

  btnStartDownload.addEventListener("click", () => {
    const link = extractUrl(urlInput.value) || state.mediaInfo?.webpage_url;
    if (!link) return;
    startDownloadJob(link, state.selectedType, state.selectedQuality);
  });

  btnSaveGallery.addEventListener("click", handleSaveToGallery);

  btnClearHistory.addEventListener("click", () => {
    localStorage.removeItem("midiadrop_history");
    renderHistory();
  });

  // Modals
  btnShortcutModal.addEventListener("click", () => {
    refreshShortcutUrls();
    shortcutModal.classList.remove("hidden");
  });
  btnCloseModal.addEventListener("click", () => shortcutModal.classList.add("hidden"));
  shortcutModal.addEventListener("click", (e) => {
    if (e.target === shortcutModal) shortcutModal.classList.add("hidden");
  });

  btnCopyEndpoint.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(shortcutApiUrl.textContent);
      btnCopyEndpoint.textContent = "Copiado!";
      setTimeout(() => (btnCopyEndpoint.textContent = "Copiar"), 1500);
    } catch {
      btnCopyEndpoint.textContent = "Selecione acima";
    }
  });

  // Auth modal
  btnAuthSubmit.addEventListener("click", async () => {
    const pw = authPasswordInput.value.trim();
    if (!pw) return;
    state.token = pw;
    localStorage.setItem("midiadrop_token", pw);
    authError.classList.add("hidden");
    authModal.classList.add("hidden");
    showToast("Senha salva! Tente novamente.", "success");
  });

  // Init
  async function init() {
    setTab("youtube");
    setAnalyzeLoading(false);
    renderHistory();
    refreshShortcutUrls();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }

    // Check if URL was passed via query string (e.g., ?url=...)
    const params = new URLSearchParams(window.location.search);
    const sharedUrl = params.get("url") || params.get("text");
    if (sharedUrl && extractUrl(sharedUrl)) {
      urlInput.value = extractUrl(sharedUrl);
      updateClearButton();
      analyzeUrl(sharedUrl, true);
    }

    try {
      const res = await fetch("/api/health");
      const health = await res.json();
      if (health.auth_required && !state.token) {
        authModal.classList.remove("hidden");
      }
    } catch {
      // ignore initial offline error
    }
  }

  init();
})();

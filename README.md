# MidiaDrop — Web App (PWA) + Atalho iPhone

Downloader pessoal de **YouTube, TikTok e Instagram** com interface em abas, colagem automática ao tocar no campo, escolha de **MP4 (todas as qualidades disponíveis)** ou **MP3 (320 / 192 / 128 kbps)**, botão **Salvar na Galeria (Fotos)** no iPhone e endpoint pronto para o app **Atalhos (Shortcuts)** da Apple.

## Recursos
- **Abas dedicadas** para **YouTube**, **TikTok** e **Instagram**, com detecção automática quando você cola um link de outra rede.
- **Colar automático:** ao tocar na barra de link vazia, lê a área de transferência e já analisa o vídeo (ou inicia o download direto se o modo **Baixar direto** estiver ligado).
- **MP4 compatível com iPhone:** prioriza vídeos H.264 + AAC em MP4 para abrir e salvar normalmente no app Fotos do iOS.
- **Áudio MP3:** extração direta em 320, 192 ou 128 kbps.
- **Salvar na Galeria (Fotos):** usa a API nativa de compartilhamento do iOS para enviar o vídeo direto ao Rolo da Câmera.
- **Atalho do iPhone (`/api/shortcut`):** permite baixar pelo menu **Compartilhar** dentro do TikTok, Instagram e YouTube em apenas 1 toque.
- **Proteção opcional por senha:** defina a variável de ambiente `APP_PASSWORD` para compartilhar o link com outras pessoas com controle de acesso.

---

## Como rodar no seu PC (Windows)
No PowerShell, dentro desta pasta:
```powershell
.\start.ps1
```
Depois acesse `http://localhost:8000` no navegador.

---

## Como publicar na nuvem (para acessar de qualquer lugar no 4G/5G e compartilhar)

Este projeto já inclui **`Dockerfile`** e **`render.yaml`** (com `ffmpeg`, `yt-dlp` e `nodejs` configurados).

### Opção 1: Render.com (plano gratuito disponível)
1. Suba esta pasta para um repositório no GitHub (pode ser privado).
2. Acesse [render.com](https://render.com) → **New +** → **Web Service** (ou **Blueprint** usando o `render.yaml`).
3. Conecte seu repositório e clique em **Deploy**.
4. Em poucos minutos você terá um endereço HTTPS próprio (ex: `https://midiadrop-xxxx.onrender.com`).

### Opção 2: Railway.app ou Fly.io
- Basta conectar o repositório GitHub — ambos detectam o `Dockerfile` automaticamente e colocam no ar com HTTPS.

### Dica extra (opcional)
- **Senha de acesso:** crie a variável de ambiente `APP_PASSWORD` no painel do Render/Railway se quiser proteger seu servidor.
- **Cookies do YouTube/Instagram:** caso algum IP de nuvem peça login no YouTube, exporte seu `cookies.txt` em Base64 e defina a variável `COOKIES_TXT_B64`.

---

## Como adicionar na Tela de Início do iPhone
1. Abra o link do seu MidiaDrop no **Safari** do iPhone.
2. Toque no botão **Compartilhar** (quadrado com seta para cima).
3. Toque em **Adicionar à Tela de Início**.

## Como criar o Atalho do iPhone (Compartilhar → Galeria)
Dentro do próprio site, toque no botão **"Atalho iPhone"** no canto superior direito — ele já mostra o endereço exato do seu servidor e os 4 blocos para montar no app Atalhos em 1 minuto.

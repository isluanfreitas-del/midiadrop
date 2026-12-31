# Inicia o MidiaDrop localmente no Windows
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".venv")) {
    Write-Host "Criando ambiente virtual Python..."
    python -m venv .venv
}

& ".\.venv\Scripts\pip.exe" install -q -r requirements.txt
Write-Host ""
Write-Host "MidiaDrop rodando! Abra no navegador: http://localhost:8000" -ForegroundColor Green
Write-Host "No celular na mesma rede Wi-Fi, use o IP local deste PC na porta 8000." -ForegroundColor Cyan
Write-Host ""
& ".\.venv\Scripts\uvicorn.exe" app.main:app --host 0.0.0.0 --port 8000

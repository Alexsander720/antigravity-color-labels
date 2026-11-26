param(
    [string]$AsarPath = "$env:LOCALAPPDATA\Programs\antigravity\resources\app.asar",
    [string]$ExePath = "$env:LOCALAPPDATA\Programs\antigravity\Antigravity.exe"
)

$ErrorActionPreference = 'Stop'
$ModDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PatcherPy = Join-Path $ModDir 'asar_patch.py'

# Если Antigravity не запущена и обновилась (перезаписала app.asar) — авто-перепатчим перед стартом
$running = Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue
if (-not $running -and (Test-Path $AsarPath)) {
    & python $PatcherPy --action status --asar $AsarPath | Out-Null
    if ($LASTEXITCODE -eq 2) {
        Write-Host "Обнаружено обновление Antigravity — переустанавливаю ColorMod..." -ForegroundColor Cyan
        & python $PatcherPy --action patch --asar $AsarPath --mod-dir $ModDir
    }
}

Start-Process -FilePath $ExePath

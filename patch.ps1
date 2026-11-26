param(
    [switch]$ForceClose,
    [switch]$NoRelaunch,
    [string]$AsarPath = "$env:LOCALAPPDATA\Programs\antigravity\resources\app.asar",
    [string]$ExePath = "$env:LOCALAPPDATA\Programs\antigravity\Antigravity.exe"
)

$ErrorActionPreference = 'Stop'
$ModDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PatcherPy = Join-Path $ModDir 'asar_patch.py'

function Stop-AntigravityIfRunning {
    $procs = Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue
    if (-not $procs) { return $false }

    if (-not $ForceClose) {
        $ans = Read-Host "Antigravity сейчас запущена. Закрыть её, применить мод и запустить снова? [Y/n]"
        if ($ans -match '^[nNнН]') {
            Write-Host "Отменено. Закрой Antigravity вручную и запусти patch.ps1 снова." -ForegroundColor Yellow
            exit 0
        }
    }

    Write-Host "Закрываю Antigravity..." -ForegroundColor Cyan
    $procs | Stop-Process -Force -ErrorAction SilentlyContinue

    for ($i = 0; $i -lt 30; $i++) {
        if (-not (Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 300
    }
    Start-Sleep -Milliseconds 500
    return $true
}

if (-not (Test-Path $AsarPath)) {
    throw "Файл app.asar не найден: $AsarPath"
}

$wasRunning = Stop-AntigravityIfRunning

Write-Host "Применяю AntigravityColorMod..." -ForegroundColor Cyan
& python $PatcherPy --action patch --asar $AsarPath --mod-dir $ModDir
if ($LASTEXITCODE -ne 0) {
    throw "Патчер завершился с кодом $LASTEXITCODE"
}

Write-Host "Готово! Мод установлен." -ForegroundColor Green

if ((-not $NoRelaunch) -and ($wasRunning -or (Test-Path $ExePath))) {
    Write-Host "Запускаю Antigravity..." -ForegroundColor Cyan
    Start-Process -FilePath $ExePath
}

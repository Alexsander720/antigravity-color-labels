param(
    [switch]$ForceClose,
    [switch]$NoRelaunch,
    [string]$AsarPath = "$env:LOCALAPPDATA\Programs\antigravity\resources\app.asar",
    [string]$ExePath = "$env:LOCALAPPDATA\Programs\antigravity\Antigravity.exe"
)

$ErrorActionPreference = 'Stop'
$ModDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PatcherPy = Join-Path $ModDir 'asar_patch.py'

$procs = Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue
$wasRunning = $false
if ($procs) {
    if (-not $ForceClose) {
        $ans = Read-Host "Antigravity запущена. Закрыть её и откатить мод? [Y/n]"
        if ($ans -match '^[nNнН]') {
            Write-Host "Отменено." -ForegroundColor Yellow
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
    $wasRunning = $true
}

Write-Host "Откатываю AntigravityColorMod..." -ForegroundColor Cyan
& python $PatcherPy --action unpatch --asar $AsarPath
if ($LASTEXITCODE -ne 0) {
    throw "Откат завершился с кодом $LASTEXITCODE"
}

Write-Host "Оригинальный app.asar восстановлен." -ForegroundColor Green

if ((-not $NoRelaunch) -and $wasRunning -and (Test-Path $ExePath)) {
    Write-Host "Запускаю Antigravity..." -ForegroundColor Cyan
    Start-Process -FilePath $ExePath
}

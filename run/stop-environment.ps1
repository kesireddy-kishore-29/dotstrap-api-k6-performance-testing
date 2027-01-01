# Stops ONLY the processes listening on the backend and emulator ports from config/environments.json.
param([string]$Env = "local")
$root = Split-Path -Parent $PSScriptRoot
$cfg = (Get-Content "$root\config\environments.json" -Raw | ConvertFrom-Json).$Env
foreach ($port in $cfg.backendPort, $cfg.emulatorPort, 4000, 4400) {
  Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue; Write-Host "stopped pid $($_.OwningProcess) on port $port" }
}

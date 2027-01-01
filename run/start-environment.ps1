# Starts the Firestore emulator and the Dotstrap backend (pointed at the emulator) in two new windows.
# Everything comes from config/environments.json; override the project location with -ProjectDir.
param([string]$Env = "local", [string]$ProjectDir)
$root = Split-Path -Parent $PSScriptRoot
$cfg = (Get-Content "$root\config\environments.json" -Raw | ConvertFrom-Json).$Env
if (-not $ProjectDir) { $ProjectDir = (Resolve-Path (Join-Path $root $cfg.projectDir)).Path }
$regions = (Get-Content "$ProjectDir\backend\.env.emulator" | Where-Object { $_ -like "DOTSTRAP_REGIONS=*" }) -replace '^DOTSTRAP_REGIONS=','' -replace "$($cfg.emulatorProject)`"","$($cfg.firebaseAuthProject)`""
Start-Process powershell -ArgumentList "-NoExit","-Command","cd '$ProjectDir'; firebase emulators:start --only firestore --project $($cfg.emulatorProject) --config firebase.json"
Start-Sleep 20
# The token audience is the Firebase Auth project because the test tokens are real Google tokens for it;
# FIRESTORE_EMULATOR_HOST keeps every database call on the local emulator regardless.
# Settings go in as environment variables (inherited by the new window): passing the JSON on a command line mangles its quotes.
$env:DOTSTRAP_REGIONS = $regions
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:$($cfg.emulatorPort)"
$env:DOTSTRAP_RATE_LIMIT_PER_MINUTE = "$($cfg.rateLimitPerMinute)"
$env:DOTSTRAP_RATE_LIMIT_GLOBAL_PER_MINUTE = "$($cfg.rateLimitGlobalPerMinute)"
$env:PORT = "$($cfg.backendPort)"
Start-Process powershell -WorkingDirectory "$ProjectDir\backend" -ArgumentList "-NoExit","-Command","node --env-file=.env.local --import tsx src/entrypoint/local.ts"
Write-Host "Started. Wait ~20 s, then check $($cfg.baseUrl)/healthz"

# The single entry point.
#   run\perf.ps1                              -> full campaign for all three modules (about 70 minutes)
#   run\perf.ps1 -Module m2 -Profile load     -> one module, one profile (Repeat defaults from the campaign plan, else 1)
#   run\perf.ps1 -Profile smoke               -> all modules, 30 s each
# Modules: m1 | m2 | m3 | all.  Profiles: see config/workloads.json (smoke baseline load stress spike soak) or "campaign".
# Output: results/<campaign>/<module>/<profile>-<n>/{summary.json,dashboard.html,console.txt,resources.csv,meta.json}
param(
  [ValidateSet("all","m1","m2","m3")][string]$Module = "all",
  [string]$Profile = "campaign",
  [int]$Repeat = 0,
  [int]$FirstRun = 1,   # number of the first run in a series; use 2 to ADD a run next to an existing run 1
  [string]$Campaign = (Get-Date -Format "yyyy-MM-dd_HH-mm"),
  [string]$Env = "local"
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$env:Path = [Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [Environment]::GetEnvironmentVariable("Path","User")
$cfg = (Get-Content config\environments.json -Raw | ConvertFrom-Json).$Env
$work = Get-Content config\workloads.json -Raw | ConvertFrom-Json
$mods = Get-Content config\modules.json -Raw | ConvertFrom-Json

if (-not (Get-Command k6 -ErrorAction SilentlyContinue)) { Write-Error "k6 is not installed. Run: winget install GrafanaLabs.k6"; exit 2 }
try { Invoke-RestMethod "$($cfg.baseUrl)/healthz" -TimeoutSec 5 | Out-Null } catch { Write-Error "Nothing answers at $($cfg.baseUrl). Run run\start-environment.ps1 first."; exit 2 }

if ($Profile -eq "campaign") { $plan = $work.campaign } else {
  $r = 1
  if ($Repeat -gt 0) { $r = $Repeat } else {
    $entry = $work.campaign | Where-Object { $_.profile -eq $Profile } | Select-Object -First 1
    if ($entry) { $r = [int]$entry.repeat }
  }
  $plan = @([pscustomobject]@{ profile = $Profile; repeat = $r })
}
if ($Profile -ne "campaign" -and -not $work.profiles.$Profile) { Write-Error "Unknown profile '$Profile'."; exit 2 }
$moduleIds = if ($Module -eq "all") { @("m1","m2","m3") } else { @($Module) }
$base = "results/$Campaign"
$failedRuns = @(); $erroredRuns = @()

foreach ($m in $moduleIds) {
  $def = $mods.modules.$m
  Write-Host "`n######## $($def.id.ToUpper()) $($def.name) ########" -ForegroundColor Cyan
  # Tokens last one hour: mint fresh ones for every module block (a block is well under an hour).
  Write-Host "Minting fresh test tokens..."
  node tools/seed.mjs 10 | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Error "Seeding failed. Is the backend running and is gcloud application-default login done?"; exit 2 }

  foreach ($item in $plan) {
    $reps = if ($Repeat -gt 0 -and $Profile -eq "campaign") { $Repeat } else { [int]$item.repeat }
    for ($n = $FirstRun; $n -lt ($FirstRun + $reps); $n++) {
      $dir = "$base/$m/$($item.profile)-$n"
      New-Item -ItemType Directory -Force $dir | Out-Null
      Write-Host "`n=== $m $($item.profile) run $n ===" -ForegroundColor Yellow
      $stop = "$dir/.stop"; Remove-Item $stop -ErrorAction SilentlyContinue
      $mon = Start-Job -ScriptBlock { param($f,$o,$s,$b,$e) & $f -OutFile $o -StopFile $s -BackendPort $b -EmulatorPort $e } -ArgumentList (Resolve-Path tools\monitor.ps1).Path, (Join-Path $root "$dir/resources.csv"), (Join-Path $root $stop), $cfg.backendPort, $cfg.emulatorPort
      $started = Get-Date
      $env:K6_WEB_DASHBOARD = "true"; $env:K6_WEB_DASHBOARD_PORT = "-1"; $env:K6_WEB_DASHBOARD_EXPORT = "$dir/dashboard.html"
      $ErrorActionPreference = "Continue"   # k6 writes warnings to stderr (for example "Insufficient VUs"); they must not abort the runner
      k6 run -e ENV=$Env -e PROFILE=$($item.profile) --summary-export="$dir/summary.json" $def.script 2>&1 | Tee-Object "$dir/console.txt" | Select-String -Pattern "checks_|iterations\.|http_req_failed\.|thresholds|ERRO|WARN" | ForEach-Object { $_.Line }
      $code = $LASTEXITCODE
      $ErrorActionPreference = "Stop"
      New-Item $stop -ItemType File -Force | Out-Null; Wait-Job $mon -Timeout 15 | Out-Null; Remove-Job $mon -Force; Remove-Item $stop -ErrorAction SilentlyContinue
      @{ module = $m; profile = $item.profile; run = $n; exitCode = $code; startedAt = $started.ToString("o"); endedAt = (Get-Date).ToString("o"); env = $Env } | ConvertTo-Json | Set-Content "$dir/meta.json"
      if ($code -eq 99) { $failedRuns += "$m/$($item.profile)-$n" } elseif ($code -ne 0) { $erroredRuns += "$m/$($item.profile)-$n (exit $code)" }
      Start-Sleep -Seconds 10   # cool-down so one run's load does not leak into the next
    }
  }
}
Write-Host "`nResults: $base"
if ($erroredRuns.Count) { Write-Host "RUN ERRORS: $($erroredRuns -join ', ')" -ForegroundColor Red }
if ($failedRuns.Count) { Write-Host "Thresholds crossed in: $($failedRuns -join ', ')  (expected for stress/spike observation runs)" -ForegroundColor Yellow }
if (-not $erroredRuns.Count -and -not $failedRuns.Count) { Write-Host "All thresholds passed." -ForegroundColor Green }
if ($erroredRuns.Count) { exit 1 }

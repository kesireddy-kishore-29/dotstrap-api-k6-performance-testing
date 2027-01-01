# Samples machine and process resource use into a CSV until a stop file appears.
#   powershell -File tools\monitor.ps1 -OutFile run.csv -StopFile run.stop -BackendPort 8787 -EmulatorPort 8080
# Columns: time, dt_s (real seconds since the previous sample), system CPU %, free RAM (MB), then CPU % of the whole
# machine and working set (MB) for the backend (node), the Firestore emulator (java) and the load generator (k6).
# CPU % uses the REAL elapsed time between samples (a busy machine makes sampling slower, so intervals are not fixed).
param([string]$OutFile, [string]$StopFile, [int]$BackendPort = 8787, [int]$EmulatorPort = 8080, [int]$IntervalSec = 2)
$cores = [Environment]::ProcessorCount
$cpuCounter = New-Object System.Diagnostics.PerformanceCounter("Processor", "% Processor Time", "_Total")
$ramCounter = New-Object System.Diagnostics.PerformanceCounter("Memory", "Available MBytes")
[void]$cpuCounter.NextValue()
function PidOnPort($port) { (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess }
$roles = [ordered]@{ backend = $null; emulator = $null; k6 = $null }
$prev = @{}
$sw = [System.Diagnostics.Stopwatch]::StartNew(); $last = 0.0
"time,dt_s,system_cpu_pct,free_ram_mb," + (($roles.Keys | ForEach-Object { "${_}_cpu_pct,${_}_ram_mb" }) -join ",") | Set-Content $OutFile
while (-not (Test-Path $StopFile)) {
  Start-Sleep -Seconds $IntervalSec
  # k6 starts after this monitor does, so process ids are looked up again on every sample.
  $roles["backend"] = PidOnPort $BackendPort; $roles["emulator"] = PidOnPort $EmulatorPort
  $roles["k6"] = (Get-Process k6 -ErrorAction SilentlyContinue | Select-Object -First 1).Id
  $now = $sw.Elapsed.TotalSeconds; $dt = $now - $last; $last = $now
  $cells = foreach ($r in @($roles.Keys)) {
    $p = if ($roles[$r]) { Get-Process -Id $roles[$r] -ErrorAction SilentlyContinue } else { $null }
    if ($p) {
      $cpu = $p.TotalProcessorTime.TotalSeconds
      if ($prev.ContainsKey($r) -and $prev[$r] -le $cpu) { $pct = [math]::Round(100 * ($cpu - $prev[$r]) / ($dt * $cores), 2) } else { $pct = "" }
      $prev[$r] = $cpu
      "{0},{1}" -f $pct, [math]::Round($p.WorkingSet64 / 1MB)
    } else { $prev.Remove($r); "," }
  }
  "{0},{1},{2},{3},{4}" -f (Get-Date -Format "HH:mm:ss"), [math]::Round($dt, 2), [math]::Round($cpuCounter.NextValue(), 1), [math]::Round($ramCounter.NextValue()), ($cells -join ",") | Add-Content $OutFile
}

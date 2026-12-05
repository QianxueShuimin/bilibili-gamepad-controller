# Stop the dedicated Edge instance started by launch-edge.ps1.
# Kills only the recorded process tree (taskkill /T), never the user's own browser.
$pidFile = Join-Path $env:TEMP "bgp-e2e-edge.pid"

if (Test-Path $pidFile) {
  $oldPid = Get-Content $pidFile -ErrorAction SilentlyContinue
  if ($oldPid) { & taskkill.exe /PID ([int]$oldPid) /T /F 2>$null | Out-Null }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}

Write-Host "Stopped E2E Edge instance"

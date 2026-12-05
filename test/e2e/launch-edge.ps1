# Start a dedicated Edge instance (with the extension loaded) for E2E tests.
# Only kills msedge processes that use THIS test profile, never the user's own browser.
param(
  [string]$Edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
  [int]$DebugPort = 9335,
  [string]$ExtensionDir = "",
  [switch]$Headful,
  [int]$WaitSeconds = 8
)

$ErrorActionPreference = "Stop"

$root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
if (-not $ExtensionDir) { $ExtensionDir = Join-Path $root ".e2e-ext" }

if (-not (Test-Path (Join-Path $ExtensionDir "manifest.json"))) {
  Write-Host "Preparing E2E extension copy..."
  & node (Join-Path $root "test\e2e\prepare.js") | Out-Null
}

$profile = Join-Path $env:TEMP "bgp-e2e-profile"
$errFile = Join-Path $env:TEMP "bgp-e2e-edge-error.log"
$outFile = Join-Path $env:TEMP "bgp-e2e-edge-output.log"
$pidFile = Join-Path $env:TEMP "bgp-e2e-edge.pid"

if (Test-Path $pidFile) {
  $oldPid = Get-Content $pidFile -ErrorAction SilentlyContinue
  if ($oldPid) { & taskkill.exe /PID ([int]$oldPid) /T /F 2>$null | Out-Null }
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 800

Remove-Item -Recurse -Force $profile -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $profile | Out-Null

$args = @(
  "--remote-debugging-port=$DebugPort",
  "--user-data-dir=$profile",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-sync",
  "--disable-gpu",
  "--disable-extensions-except=$ExtensionDir",
  "--load-extension=$ExtensionDir",
  "--window-size=1280,900"
)
if (-not $Headful) { $args += "--headless=new" }
$args += "about:blank"

Write-Host "Starting Edge (headless=$(-not $Headful))..."
$process = Start-Process -FilePath $Edge -ArgumentList $args -PassThru -RedirectStandardError $errFile -RedirectStandardOutput $outFile -WindowStyle Hidden
Set-Content -Path $pidFile -Value $process.Id

$ready = $false
for ($i = 0; $i -lt $WaitSeconds * 2; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$DebugPort/json/version" -TimeoutSec 2 -UseBasicParsing
    if ($response.StatusCode -eq 200) { $ready = $true; break }
  } catch { }
}

Write-Host "Edge PID: $($process.Id)  CDP ready: $ready"
if (Test-Path $errFile) {
  Write-Host "--- Edge stderr (tail) ---"
  Get-Content $errFile -Tail 5 -ErrorAction SilentlyContinue
}
if (-not $ready) { exit 1 }
exit 0

# Build the deliverable.
#
# Outputs:
#   dist/bilibili-gamepad-controller-v<version>/      -> directly loadable unpacked folder
#   dist/bilibili-gamepad-controller-v<version>.zip   -> spec-compliant zip (forward-slash entries)
#
# NOTE: PowerShell 5.1's ZipFile/Compress-Archive writes "\" as separator on Windows,
# which some extractors (e.g. Windows 11 built-in zip) flatten into broken file names.
# This script builds the archive entry-by-entry using "/" to stay spec compliant.
param(
  [string]$Version = ""
)

$ErrorActionPreference = "Stop"

$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$manifest = Get-Content (Join-Path $root "manifest.json") -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $Version) { $Version = $manifest.version }

$distDir = Join-Path $root "dist"
$folder = Join-Path $distDir "bilibili-gamepad-controller-v$Version"
$zipPath = Join-Path $distDir "bilibili-gamepad-controller-v$Version.zip"

if (Test-Path $folder) { Remove-Item -Recurse -Force $folder }
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
New-Item -ItemType Directory -Force -Path $folder | Out-Null

# Copy only what an extension needs (manifest.json must sit at the folder root)
Copy-Item (Join-Path $root "manifest.json") $folder
Copy-Item (Join-Path $root "README.md") $folder
Copy-Item (Join-Path $root "INSTALL.txt") $folder
Copy-Item (Join-Path $root "LICENSE") $folder
Copy-Item (Join-Path $root "CHANGELOG.md") $folder
Copy-Item -Recurse (Join-Path $root "icons") (Join-Path $folder "icons")
Copy-Item -Recurse (Join-Path $root "src") (Join-Path $folder "src")

Get-ChildItem -Recurse -File -Path $folder |
  Where-Object { $_.Name -like "*.map" -or $_.Name -eq ".DS_Store" -or $_.Name -eq "Thumbs.db" } |
  Remove-Item -Force

# --- Build zip manually with forward-slash entry names ---
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$files = Get-ChildItem -Recurse -File -Path $folder | Sort-Object FullName
$fileStream = [System.IO.File]::Create($zipPath)
$archive = New-Object System.IO.Compression.ZipArchive($fileStream, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($file in $files) {
    $relative = $file.FullName.Substring($folder.Length + 1).Replace('\', '/')
    $entry = $archive.CreateEntry($relative, [System.IO.Compression.CompressionLevel]::Optimal)
    $entryStream = $entry.Open()
    $source = [System.IO.File]::OpenRead($file.FullName)
    try { $source.CopyTo($entryStream) } finally { $source.Dispose(); $entryStream.Dispose() }
  }
} finally {
  $archive.Dispose()
  $fileStream.Dispose()
}

# --- Verify the archive is spec compliant ---
$check = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
$bad = @($check.Entries | Where-Object { $_.FullName.Contains('\') })
$count = $check.Entries.Count
$check.Dispose()

Write-Host "Unpacked folder: $folder"
Write-Host "Zip:             $zipPath"
Write-Host "Zip entries:     $count  (backslash entries: $($bad.Count))"
if ($bad.Count -gt 0) {
  Write-Warning "Zip still contains backslash entries!"
  exit 1
}
Get-ChildItem $zipPath | Select-Object Name, Length | Format-Table -AutoSize

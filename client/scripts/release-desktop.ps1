$ErrorActionPreference = 'Stop'

# The 1.7.7 bridge must publish Electron and Tauri at the same version. Build
# Tauri first, then Electron recalculates every legacy compatibility hash.
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'release-tauri.ps1')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

npm run dist:win
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

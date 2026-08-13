$ErrorActionPreference = 'Stop'

# The 1.7.7 bridge must publish Electron and Tauri at the same version. Build
# Tauri first, then Electron recalculates every legacy compatibility hash.
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'release-tauri.ps1')

# The Tauri step is EXPECTED to exit non-zero on a fresh version bump, and that
# is not a build failure. Both dist:tauri and dist:win end with
# gen-desktop-hashes.cjs, which refuses to write the manifest until all three
# artifacts of the current version exist — so the first of the two builds always
# throws. Aborting here on the exit code alone meant release:desktop could never
# reach Electron after a version bump (caught while releasing 2.6.0).
#
# Distinguish the two cases by the artifact itself rather than by the exit code:
# a genuinely broken Tauri build leaves no installer for this version.
if ($LASTEXITCODE -ne 0) {
  $root = Split-Path -Parent $PSScriptRoot
  $version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
  $bundle = Join-Path $root "src-tauri\target\release\bundle\nsis\TarnVeil Tauri Beta_${version}_x64-setup.exe"
  if (-not (Test-Path -LiteralPath $bundle -PathType Leaf)) {
    Write-Host "Tauri build failed: $bundle was not produced."
    exit $LASTEXITCODE
  }
  if (-not (Test-Path -LiteralPath "$bundle.sig" -PathType Leaf)) {
    # Without the Ed25519 signature the updater rejects the download, and it does
    # so silently from the user's side. Never let that reach the manifest.
    Write-Host "Tauri installer is not signed: $bundle.sig is missing."
    exit $LASTEXITCODE
  }
  Write-Host "Tauri $version built and signed; the manifest is written by dist:win below."
}

npm run dist:win
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

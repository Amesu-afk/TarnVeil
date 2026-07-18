$ErrorActionPreference = 'Stop'

$keyPath = if ($env:TAURI_SIGNING_PRIVATE_KEY_PATH) {
  $env:TAURI_SIGNING_PRIVATE_KEY_PATH
} else {
  Join-Path $HOME '.tauri\tarnveil-updater.key'
}

if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) {
  throw "Tauri updater key was not found: $keyPath"
}

$passwordPath = Join-Path (Split-Path -Parent $keyPath) 'tarnveil-updater.password'
if (-not $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
  if (-not (Test-Path -LiteralPath $passwordPath -PathType Leaf)) {
    throw "Tauri updater key password was not found: $passwordPath"
  }
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content -LiteralPath $passwordPath -Raw).Trim()
}

$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -LiteralPath $keyPath -Raw
$env:Path = "$(Join-Path $HOME '.cargo\bin');$env:Path"
npm run dist:tauri
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

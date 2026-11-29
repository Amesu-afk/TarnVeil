$keyPath = if ($env:TAURI_SIGNING_PRIVATE_KEY_PATH) {
  $env:TAURI_SIGNING_PRIVATE_KEY_PATH
} else {
  Join-Path $HOME '.tauri\tarnveil-updater.key'
}

if (-not (Test-Path -LiteralPath $keyPath -PathType Leaf)) {
  throw "Tauri updater key was not found: $keyPath"
}

# Never discover a password beside the private key. A leaked key directory must
# not silently supply the second factor; the owner must opt in to an environment
# variable or a separate, explicitly named password file.
if (-not (Test-Path Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)) {
  $passwordFile = $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD_FILE
  if ([string]::IsNullOrWhiteSpace($passwordFile)) {
    throw 'Tauri updater key password is required: set TAURI_SIGNING_PRIVATE_KEY_PASSWORD or explicitly set TAURI_SIGNING_PRIVATE_KEY_PASSWORD_FILE'
  }

  $passwordFile = [System.IO.Path]::GetFullPath($passwordFile)
  $fullKeyPath = [System.IO.Path]::GetFullPath($keyPath)
  $forbiddenAdjacentPassword = [System.IO.Path]::GetFullPath(
    (Join-Path (Split-Path -Parent $fullKeyPath) 'tarnveil-updater.password')
  )
  if ($passwordFile -ieq $fullKeyPath -or $passwordFile -ieq $forbiddenAdjacentPassword) {
    throw 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD_FILE must name a separate password file; the private key and adjacent tarnveil-updater.password are forbidden'
  }
  if (-not (Test-Path -LiteralPath $passwordFile -PathType Leaf)) {
    throw "Tauri updater key password file was not found: $passwordFile"
  }
  # Remove only the file's line ending. Passwords may legitimately contain spaces.
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content -LiteralPath $passwordFile -Raw).TrimEnd([char[]]"`r`n")
}

$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -LiteralPath $keyPath -Raw

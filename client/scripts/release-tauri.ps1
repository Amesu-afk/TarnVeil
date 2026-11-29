$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'verify-authenticode.ps1')
Assert-WindowsSigningEnvironment

. (Join-Path $PSScriptRoot 'load-tauri-signing-key.ps1')
$env:Path = "$(Join-Path $HOME '.cargo\bin');$env:Path"
npm run dist:tauri
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

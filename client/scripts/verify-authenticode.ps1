param(
  # Distribution commands verify only the artifacts they just produced. The
  # combined release gate checks both shells.
  [switch]$ElectronOnly,
  [switch]$TauriOnly
)

$ErrorActionPreference = 'Stop'

function Assert-WindowsSigningEnvironment {
  # electron-builder supports WIN_* with CSC_* fallbacks. Normalize to WIN_* so
  # the same environment is explicit for every child process, without putting a
  # certificate path or password in package.json or on a command line.
  if ([string]::IsNullOrWhiteSpace($env:WIN_CSC_LINK)) {
    if ([string]::IsNullOrWhiteSpace($env:CSC_LINK)) {
      throw 'Windows Authenticode certificate is required: set WIN_CSC_LINK (or CSC_LINK) to the owner-provided signing certificate'
    }
    $env:WIN_CSC_LINK = $env:CSC_LINK
  }

  if (-not (Test-Path Env:WIN_CSC_KEY_PASSWORD)) {
    if (-not (Test-Path Env:CSC_KEY_PASSWORD)) {
      throw 'Windows Authenticode certificate password is required: set WIN_CSC_KEY_PASSWORD (or CSC_KEY_PASSWORD)'
    }
    $env:WIN_CSC_KEY_PASSWORD = $env:CSC_KEY_PASSWORD
  }

  if ([string]::IsNullOrWhiteSpace($env:WIN_CSC_CERT_SHA256)) {
    throw 'WIN_CSC_CERT_SHA256 is required: set the owner-approved Authenticode certificate SHA-256'
  }
  $env:WIN_CSC_CERT_SHA256 = $env:WIN_CSC_CERT_SHA256 -replace '[\s:]', ''
}

function Assert-AuthenticodeSignature {
  param(
    [Parameter(Mandatory = $true)][object]$Signature,
    [string]$InstallerPath = '<installer>'
  )

  if ($null -eq $Signature) { throw "Authenticode signature could not be read: $InstallerPath" }
  $status = [System.Management.Automation.SignatureStatus]$Signature.Status
  if ($status -eq [System.Management.Automation.SignatureStatus]::NotSigned) {
    throw "Authenticode NotSigned: $InstallerPath"
  }
  if ($status -ne [System.Management.Automation.SignatureStatus]::Valid) {
    throw "Authenticode signature is not Valid ($status): $InstallerPath"
  }
  if (-not [string]::IsNullOrWhiteSpace($env:WIN_CSC_CERT_SHA256)) {
    $actual = ([string]$Signature.SignerCertificate.Thumbprint) -replace '[\s:]', ''
    $expected = $env:WIN_CSC_CERT_SHA256 -replace '[\s:]', ''
    if ([string]::IsNullOrWhiteSpace($actual) -or $actual -ine $expected) {
      throw "Authenticode certificate SHA-256 mismatch: $InstallerPath"
    }
  }
}

function Assert-AuthenticodeInstallers {
  param(
    [Parameter(Mandatory = $true)][string[]]$InstallerPaths,
    [scriptblock]$SignatureReader = {
      param([string]$Path)
      Get-AuthenticodeSignature -LiteralPath $Path
    }
  )

  foreach ($installer in $InstallerPaths) {
    if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
      throw "Windows installer was not produced: $installer"
    }
    $signature = & $SignatureReader $installer
    Assert-AuthenticodeSignature -Signature $signature -InstallerPath $installer
    Write-Host "Authenticode Valid: $installer"
  }
}

function Get-WindowsInstallerPaths {
  param(
    [string]$ClientRoot = (Split-Path -Parent $PSScriptRoot),
    [switch]$ElectronOnly,
    [switch]$TauriOnly
  )

  if ($ElectronOnly -and $TauriOnly) { throw 'Choose only one of ElectronOnly or TauriOnly' }
  $version = (Get-Content -LiteralPath (Join-Path $ClientRoot 'package.json') -Raw | ConvertFrom-Json).version
  $paths = @()
  if (-not $TauriOnly) {
    $paths += Join-Path $ClientRoot "release\TarnVeil-Setup-$version.exe"
    $paths += Join-Path $ClientRoot "release\TarnVeil-$version-portable.exe"
  }
  if (-not $ElectronOnly) {
    $paths += Join-Path $ClientRoot "src-tauri\target\release\bundle\nsis\TarnVeil Tauri Beta_${version}_x64-setup.exe"
  }
  return $paths
}

# Dot-sourcing exposes the policy to release scripts/tests without running a gate.
if ($MyInvocation.InvocationName -ne '.') {
  if ($ElectronOnly -and $TauriOnly) { throw 'Choose only one of ElectronOnly or TauriOnly' }
  $installers = @(Get-WindowsInstallerPaths -ElectronOnly:$ElectronOnly -TauriOnly:$TauriOnly)
  Assert-AuthenticodeInstallers -InstallerPaths $installers
}

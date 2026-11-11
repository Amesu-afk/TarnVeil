param(
  # Without switches this prepares and signs a local directory only.
  [switch]$UploadDraft,
  [switch]$Publish,
  [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
$clientRoot = Split-Path -Parent $PSScriptRoot
$projectRoot = Split-Path -Parent $clientRoot
$source = Get-Content -LiteralPath (Join-Path $clientRoot 'update-source.json') -Raw | ConvertFrom-Json
$version = (Get-Content -LiteralPath (Join-Path $clientRoot 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Release version must be X.Y.Z' }
if ($Publish -and -not $UploadDraft) { throw '-Publish requires -UploadDraft' }
if (-not $OutputDirectory) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $OutputDirectory = Join-Path $projectRoot "output\releases\$version\github-$stamp"
}
$OutputDirectory = [System.IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $OutputDirectory) { throw "Output directory already exists: $OutputDirectory" }

if ($UploadDraft) {
  if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'GitHub CLI is required: install gh and run gh auth login' }
  & gh auth status --hostname github.com
  if ($LASTEXITCODE -ne 0) { throw 'Run gh auth login before uploading a release' }
  # No updates to an existing release or tag: published assets must be immutable.
  $remote = & gh api "repos/$($source.repository)/releases?per_page=100" --jq '.[].tag_name'
  if ($LASTEXITCODE -ne 0) { throw 'Could not read existing GitHub releases' }
  if ($remote -contains "v$version") { throw "Release v$version already exists; increment the version" }
}

# Validate every installer/hash/signature before writing the prepared directory.
& node (Join-Path $PSScriptRoot 'prepare-github-release.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Release validation failed; rebuild and sign this version first' }
New-Item -ItemType Directory -Path (Split-Path -Parent $OutputDirectory) -Force | Out-Null
& node (Join-Path $PSScriptRoot 'prepare-github-release.cjs') $OutputDirectory
if ($LASTEXITCODE -ne 0) { throw 'Release staging failed' }

. (Join-Path $PSScriptRoot 'load-tauri-signing-key.ps1')
Push-Location $clientRoot
try {
  foreach ($manifest in @('desktop-release.json', 'legacy-site\desktop-release.json')) {
    & npx tauri signer sign (Join-Path $OutputDirectory $manifest)
    if ($LASTEXITCODE -ne 0) { throw "Failed to sign $manifest" }
  }
} finally { Pop-Location }

& node (Join-Path $PSScriptRoot 'verify-github-release.cjs') $OutputDirectory
if ($LASTEXITCODE -ne 0) { throw 'Signed release verification failed' }
Write-Host "Ready: $OutputDirectory"
Write-Host 'legacy-site/ contains separately signed transition manifests for installed versions that only trust tarnveil.ru.'
if (-not $UploadDraft) { return }

$plan = Get-Content -LiteralPath (Join-Path $OutputDirectory 'release-plan.json') -Raw | ConvertFrom-Json
$assetPaths = @($plan.assets | ForEach-Object { Join-Path $OutputDirectory $_ })
& gh release create "v$version" @assetPaths --repo $source.repository --title "TarnVeil $version" --notes-file (Join-Path $OutputDirectory 'RELEASE-NOTES.md') --draft
if ($LASTEXITCODE -ne 0) { throw 'Draft upload failed; inspect the GitHub draft before retrying' }
$uploadedJson = & gh api "repos/$($source.repository)/releases/tags/v$version"
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect uploaded draft assets' }
$uploaded = ($uploadedJson | ConvertFrom-Json).assets
foreach ($name in $plan.assets) {
  $asset = @($uploaded | Where-Object { $_.name -ceq $name })
  if ($asset.Count -ne 1 -or $asset[0].size -ne (Get-Item -LiteralPath (Join-Path $OutputDirectory $name)).Length) {
    throw "Draft asset verification failed: $name"
  }
  $expectedDigest = 'sha256:' + (Get-FileHash -LiteralPath (Join-Path $OutputDirectory $name) -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($asset[0].digest -cne $expectedDigest) { throw "GitHub asset checksum verification failed: $name" }
}
if (-not $Publish) { Write-Host "Draft uploaded: https://github.com/$($source.repository)/releases"; return }
& gh release edit "v$version" --repo $source.repository --draft=false --latest
if ($LASTEXITCODE -ne 0) { throw 'Could not publish the verified draft' }
$published = & gh api "repos/$($source.repository)/releases/tags/v$version" | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $published.draft -or $published.prerelease) { throw 'Published release state was not confirmed' }
$latest = & gh api "repos/$($source.repository)/releases/latest" | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $latest.tag_name -cne "v$version") { throw 'Release was published, but the latest update channel was not confirmed' }
Write-Host "Published: $($published.html_url)"

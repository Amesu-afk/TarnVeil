$ErrorActionPreference = 'Stop'
$taskSourceExpected = 'C:\Users\vanek\.codex\visualizations\2026\10\18\01a14ffa-c22b-7cc0-a30d-a58aca4ebd10'
$taskDestinationExpected = 'E:\TarnVeil_AudioLab\01a14ffa-c22b-7cc0-a30d-a58aca4ebd10'
$taskSource = (Resolve-Path -LiteralPath $taskSourceExpected).Path
$taskDestination = (Resolve-Path -LiteralPath $taskDestinationExpected).Path
if ($taskSource -ne $taskSourceExpected -or $taskDestination -ne $taskDestinationExpected) { throw 'Unexpected resolved migration paths' }
if ((Get-Item -LiteralPath $taskSource).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Source must be an ordinary directory' }
if ((Get-Item -LiteralPath $taskDestination).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Destination must be an ordinary directory' }
$taskReportDirectory = Join-Path $taskDestination 'artifact-migration-20261023'
$taskCopyReport = Get-Content -LiteralPath (Join-Path $taskReportDirectory 'copy-verification.json') -Raw | ConvertFrom-Json
$taskRecords = @(Get-Content -LiteralPath (Join-Path $taskReportDirectory 'file-hashes.json') -Raw | ConvertFrom-Json)
if (-not $taskCopyReport.allSourceFilesCopiedAndSha256Verified -or $taskCopyReport.source -ne $taskSource -or $taskCopyReport.destination -ne $taskDestination) { throw 'Copy was not verified for these exact paths' }
$taskFiles = @(Get-ChildItem -LiteralPath $taskSource -Recurse -File -Force)
if ($taskFiles.Count -ne $taskRecords.Count -or $taskFiles.Count -ne $taskCopyReport.files) { throw 'Source file set changed after copying' }
if (@(Get-ChildItem -LiteralPath $taskSource -Recurse -Force -Attributes ReparsePoint).Count) { throw 'Unexpected source reparse point' }
foreach ($taskRecord in $taskRecords) {
    $taskOriginal = [IO.Path]::GetFullPath((Join-Path $taskSource $taskRecord.path))
    $taskCopied = [IO.Path]::GetFullPath((Join-Path $taskDestination $taskRecord.path))
    if (-not $taskOriginal.StartsWith($taskSource + '\', [StringComparison]::OrdinalIgnoreCase) -or -not $taskCopied.StartsWith($taskDestination + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'File escaped the checked roots' }
    if ((Get-Item -LiteralPath $taskOriginal).Length -ne $taskRecord.bytes -or (Get-Item -LiteralPath $taskCopied).Length -ne $taskRecord.bytes) { throw 'File size changed' }
    if ((Get-FileHash -LiteralPath $taskOriginal -Algorithm SHA256).Hash -ne $taskRecord.sha256 -or (Get-FileHash -LiteralPath $taskCopied -Algorithm SHA256).Hash -ne $taskRecord.sha256) { throw 'SHA-256 mismatch before removing original copy' }
}
$taskBeforeDelete = (Get-PSDrive -Name C).Free
# Exact resolved task-owned source was checked above; every retained E file is SHA-256 identical.
Remove-Item -LiteralPath $taskSource -Recurse -Force
if (Test-Path -LiteralPath $taskSource) { throw 'Original directory removal incomplete' }
# Historical frozen manifests keep their bytes and hashes; the old pathname redirects to E.
New-Item -ItemType Junction -Path $taskSourceExpected -Target $taskDestinationExpected | Out-Null
$taskLink = Get-Item -LiteralPath $taskSourceExpected
if ($taskLink.LinkType -ne 'Junction' -or $taskLink.Target -ne $taskDestinationExpected) { throw 'Compatibility link verification failed' }
$taskResult = [ordered]@{
    source = $taskSourceExpected
    destination = $taskDestinationExpected
    movedFiles = $taskRecords.Count
    movedLogicalBytes = $taskCopyReport.bytes
    everyFileSha256VerifiedAgainBeforeDeletion = $true
    originalDataRemoved = $true
    compatibilityJunctionOnlyAtOldPath = $true
    oldPathTarget = $taskLink.Target
    freeBeforeDeleteC = $taskBeforeDelete
    freeAfterC = (Get-PSDrive -Name C).Free
    freeAfterD = (Get-PSDrive -Name D).Free
    freeAfterE = (Get-PSDrive -Name E).Free
    frozenManifestsEdited = $false
}
$taskResult | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $taskReportDirectory 'move-result.json') -Encoding utf8
$taskResult | ConvertTo-Json -Depth 5

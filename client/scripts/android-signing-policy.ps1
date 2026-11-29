function Normalize-AndroidCertificateSha256 {
  param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Fingerprint)

  $normalized = $Fingerprint.Trim().Replace(':', '')
  if ($normalized -notmatch '^[0-9A-Fa-f]{64}$') {
    throw 'Android release certificate SHA-256 must contain exactly 64 hexadecimal digits (colon separators are allowed)'
  }
  return $normalized.ToLowerInvariant()
}

function Assert-ApksignerCertificateFingerprint {
  param(
    [Parameter(Mandatory = $true)][AllowEmptyString()][string]$ApksignerOutput,
    [Parameter(Mandatory = $true)][AllowEmptyString()][string]$ExpectedFingerprint
  )

  $expected = Normalize-AndroidCertificateSha256 -Fingerprint $ExpectedFingerprint
  $digests = [regex]::Matches(
    $ApksignerOutput,
    '(?im)^Signer #(\d+) certificate SHA-256 digest:\s*([0-9A-Fa-f:]+)\s*$'
  )
  $primary = @($digests | Where-Object { $_.Groups[1].Value -eq '1' })
  if ($primary.Count -ne 1) {
    throw 'apksigner output did not contain exactly one Signer #1 certificate SHA-256 digest'
  }

  $actual = Normalize-AndroidCertificateSha256 -Fingerprint $primary[0].Groups[2].Value
  if ($actual -cne $expected) {
    throw "APK signing certificate SHA-256 mismatch: expected $expected, got $actual"
  }
}

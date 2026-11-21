$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$html = Join-Path $root 'studio.html'
$chromeCandidates = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$browser = $chromeCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $browser) { throw 'Chrome or Edge was not found.' }

$profile = Join-Path ([System.IO.Path]::GetTempPath()) ('tarnveil-ads-render-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $profile | Out-Null

# VK Реклама просит одно объявление в четырёх пропорциях.
$formats = @(
  @{ Name = '1x1';  W = 1080; H = 1080 },
  @{ Name = '4x5';  W = 1080; H = 1350 },
  @{ Name = '9x16'; W = 1080; H = 1920 },
  @{ Name = '16x9'; W = 1920; H = 1080 }
)

function Render-Ad([string]$name, $fmt) {
  $dir = Join-Path $root $fmt.Name
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $output = Join-Path $dir ("{0}-{1}x{2}.png" -f $name, $fmt.W, $fmt.H)
  if (Test-Path -LiteralPath $output) { Remove-Item -LiteralPath $output }
  $uri = [System.Uri]::new($html).AbsoluteUri + '?ad=' + [System.Uri]::EscapeDataString($name) + '&fmt=' + $fmt.Name
  $args = @(
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--allow-file-access-from-files',
    "--user-data-dir=$profile",
    ("--window-size={0},{1}" -f $fmt.W, $fmt.H),
    "--screenshot=$output",
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=1500',
    $uri
  )
  & $browser @args | Out-Null
  if (-not (Test-Path -LiteralPath $output)) { throw "Render failed: $name $($fmt.Name)" }
  Write-Host "Rendered $($fmt.Name)/$name"
}

foreach ($fmt in $formats) {
  '01-hero', '02-noise', '03-guest', '04-spatial', '05-private', '06-devices' | ForEach-Object { Render-Ad $_ $fmt }
}

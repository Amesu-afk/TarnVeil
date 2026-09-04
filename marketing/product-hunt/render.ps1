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

$profile = Join-Path ([System.IO.Path]::GetTempPath()) ('tarnveil-product-hunt-render-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $profile | Out-Null

function Render-Slide([string]$name, [int]$width, [int]$height, [string]$fileName) {
  $output = Join-Path $root $fileName
  $uri = [System.Uri]::new($html).AbsoluteUri + '?slide=' + [System.Uri]::EscapeDataString($name)
  $args = @(
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    "--user-data-dir=$profile",
    "--window-size=$width,$height",
    "--screenshot=$output",
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=1500',
    $uri
  )
  & $browser @args | Out-Null
  if (-not (Test-Path -LiteralPath $output)) { throw "Render failed: $fileName" }
  Write-Host "Rendered $fileName"
}

Render-Slide 'thumbnail' 240 240 '00-thumbnail-240x240.png'
Render-Slide '01-hero' 1270 760 '01-hero-1270x760.png'
Render-Slide '02-communities' 1270 760 '02-communities-1270x760.png'
Render-Slide '03-voice' 1270 760 '03-voice-1270x760.png'
Render-Slide '04-smart-audio' 1270 760 '04-smart-audio-1270x760.png'
Render-Slide '05-devices' 1270 760 '05-devices-1270x760.png'
Render-Slide '06-guest' 1270 760 '06-guest-1270x760.png'
Render-Slide '07-language' 1270 760 '07-language-1270x760.png'

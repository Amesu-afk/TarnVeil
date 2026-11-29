param(
  # direct — APK для раздачи с tarnveil.ru: умеет обновить себя сам.
  # store  — сборка для каталогов приложений (Uptodown и т.п.): без права
  #          REQUEST_INSTALL_PACKAGES и без установщика APK внутри. Каталоги
  #          обновляют приложение сами, а установщик пакетов внутри APK их
  #          антивирусные проверки считают признаком дроппера.
  [ValidateSet('direct', 'store')]
  [string]$Flavor = 'direct'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'android-signing-policy.ps1')

$root = Split-Path -Parent $PSScriptRoot
$flavorTask = $Flavor.Substring(0, 1).ToUpper() + $Flavor.Substring(1)
$apk = Join-Path $root "android\app\build\outputs\apk\$Flavor\release\app-$Flavor-release.apk"
$gradle = Join-Path $root 'android\gradlew.bat'
$androidStudioJbr = Join-Path $env:ProgramFiles 'Android\Android Studio\jbr'

if ([string]::IsNullOrWhiteSpace($env:ANDROID_RELEASE_CERT_SHA256)) {
  throw 'ANDROID_RELEASE_CERT_SHA256 is required: set the owner-approved release signing certificate SHA-256 before building'
}
$expectedCertSha256 = Normalize-AndroidCertificateSha256 -Fingerprint $env:ANDROID_RELEASE_CERT_SHA256

if (-not (Test-Path -LiteralPath $gradle -PathType Leaf)) {
  throw "Android Gradle wrapper was not found: $gradle"
}
if (Test-Path -LiteralPath (Join-Path $androidStudioJbr 'bin\java.exe') -PathType Leaf) {
  # Prefer the JBR bundled with Android Studio: it avoids a stale global
  # JAVA_HOME breaking a signed release on a developer workstation.
  $env:JAVA_HOME = $androidStudioJbr
}

npm run cap:sync
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Код нейросетевых шумодавов в APK — мёртвый груз: на Android микрофон идёт прямым путём
# ради аппаратного эхоподавления, Web Audio там не поднимается вовсе, и оба режима скрыты
# из настроек. Это ворклет и worker нашей модели и чанк DeepFilterNet 3
# (~17 КБ; модели обоих фильтров в APK не входят — desktop/web берут их с сервера).
# ВНИМАНИЕ: если шумодав когда-нибудь включат на Android, эту чистку надо убрать —
# иначе фича молча не заработает именно в релизной сборке.
$worklets = Join-Path $root 'android\app\src\main\assets\public\assets'
if (Test-Path -LiteralPath $worklets) {
  foreach ($pattern in @('smartnetWorklet-*.js', 'smartnetWorker-*.js', 'deepfilternet3-*.js')) {
    Get-ChildItem -LiteralPath $worklets -Filter $pattern -ErrorAction SilentlyContinue |
      ForEach-Object {
        Write-Host "Исключено из APK (не используется на Android): $($_.Name)"
        Remove-Item -LiteralPath $_.FullName -Force
      }
  }
}

Push-Location (Join-Path $root 'android')
try {
  & .\gradlew.bat "assemble${flavorTask}Release" --no-daemon --console=plain
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Pop-Location
}

if (-not (Test-Path -LiteralPath $apk -PathType Leaf)) {
  throw "Release APK was not produced: $apk"
}

$sdkRoot = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { $null }
if (-not $sdkRoot) { throw 'ANDROID_HOME or ANDROID_SDK_ROOT is required to verify the signed APK' }
$buildTools = Get-ChildItem -LiteralPath (Join-Path $sdkRoot 'build-tools') -Directory |
  Sort-Object { [version]$_.Name } -Descending |
  Select-Object -First 1
if (-not $buildTools) { throw 'Android build-tools (apksigner) were not found' }
$apksigner = Join-Path $buildTools.FullName 'apksigner.bat'
if (-not (Test-Path -LiteralPath $apksigner -PathType Leaf)) { throw "apksigner was not found: $apksigner" }
# No --min-sdk-version override: apksigner reads the real floor from the APK.
# Pinning it below the project's minSdk (24) demands a v1/JAR signature that the
# Android plugin deliberately omits from API 24 on, so a correctly signed release
# would fail verification here. --print-certs is required for the identity gate:
# a valid signature from the wrong release key must never be published.
$signerOutput = & $apksigner verify --verbose --print-certs $apk
$verifyExitCode = $LASTEXITCODE
if ($verifyExitCode -ne 0) {
  $signerOutput | ForEach-Object { Write-Host $_ }
  throw 'APK signature verification failed'
}
Assert-ApksignerCertificateFingerprint -ApksignerOutput ($signerOutput -join "`r`n") -ExpectedFingerprint $expectedCertSha256
Write-Host "Android release certificate SHA-256 matched: $expectedCertSha256"

if ($Flavor -eq 'direct') {
  # android-release.json — манифест САМООБНОВЛЕНИЯ: он описывает APK с сайта.
  # Хэш каталожной сборки туда попасть не должен — она себя не обновляет, и её
  # содержимое отличается от раздаваемого файла.
  node (Join-Path $PSScriptRoot 'gen-android-hash.cjs') $apk
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Write-Host "Signed APK is ready: $apk"
  Write-Host 'Prepare GitHub release assets with npm run release:github after building desktop packages.'
} else {
  Write-Host "Signed store APK is ready: $apk"
  Write-Host 'Upload it to the app catalogue. Do NOT publish it as /download/tarnveil.apk and do not touch public/android-release.json.'
}

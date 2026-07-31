$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$apk = Join-Path $root 'android\app\build\outputs\apk\release\app-release.apk'
$gradle = Join-Path $root 'android\gradlew.bat'
$androidStudioJbr = Join-Path $env:ProgramFiles 'Android\Android Studio\jbr'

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
# из настроек. Это ворклет и worker GTCRN (~80 КБ суммарно) и чанк DeepFilterNet 3
# (~17 КБ; модели обоих фильтров в APK не входят — desktop/web берут их с сервера).
# ВНИМАНИЕ: если шумодав когда-нибудь включат на Android, эту чистку надо убрать —
# иначе фича молча не заработает именно в релизной сборке.
$worklets = Join-Path $root 'android\app\src\main\assets\public\assets'
if (Test-Path -LiteralPath $worklets) {
  foreach ($pattern in @('gtcrnWorklet-*.js', 'gtcrnWorker-*.js', 'deepfilternet3-*.js')) {
    Get-ChildItem -LiteralPath $worklets -Filter $pattern -ErrorAction SilentlyContinue |
      ForEach-Object {
        Write-Host "Исключено из APK (не используется на Android): $($_.Name)"
        Remove-Item -LiteralPath $_.FullName -Force
      }
  }
}

Push-Location (Join-Path $root 'android')
try {
  & .\gradlew.bat assembleRelease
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
# would fail verification here.
& $apksigner verify --verbose $apk
if ($LASTEXITCODE -ne 0) { throw 'APK signature verification failed' }

node (Join-Path $PSScriptRoot 'gen-android-hash.cjs') $apk
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Signed APK is ready: $apk"
Write-Host 'Publish it as /download/tarnveil.apk together with the updated public/android-release.json.'

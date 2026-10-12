#!/usr/bin/env bash
# Upload into server/downloads/.release-VERSION first. The deploy script calls
# this only after the new web build succeeds, immediately before publishing it.
set -euo pipefail
APP=/opt/voxgrid
VERSION=${1:-}
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'Invalid release version' >&2; exit 1; }
DOWNLOADS="$APP/server/downloads"
STAGE="$DOWNLOADS/.release-$VERSION"
FILES=(tarnveil.apk tarnveil-setup.exe tarnveil-portable.exe tarnveil-tauri-setup.exe)
for name in "${FILES[@]}"; do
  test -s "$STAGE/$name"
done
(cd "$STAGE" && sha256sum -c SHA256SUMS.txt)
node - "$APP" "$STAGE" "$VERSION" <<'VERIFY'
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const [app, stage, version] = process.argv.slice(2)
const read = name => fs.readFileSync(path.join(app, 'client/public', name))
const desktop = JSON.parse(read('desktop-release.json'))
const android = JSON.parse(read('android-release.json'))
const updater = JSON.parse(read('tauri-updater.json'))
const { verifyTauriSignature } = require(path.join(app, 'client/electron/minisign.cjs'))
if (desktop.version !== version || android.versionName !== version || updater.version !== version) throw Error('Release versions differ')
if (!verifyTauriSignature(read('desktop-release.json'), read('desktop-release.json.sig'))) throw Error('Invalid desktop manifest signature')
const expected = {
  'tarnveil.apk': android.sha256,
  'tarnveil-setup.exe': desktop.sha256,
  'tarnveil-portable.exe': desktop.portable.sha256,
  'tarnveil-tauri-setup.exe': desktop.tauri.sha256,
}
for (const [name, hash] of Object.entries(expected)) {
  const bytes = fs.readFileSync(path.join(stage, name))
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== hash) throw Error('Manifest checksum differs: ' + name)
  if (name === 'tarnveil-tauri-setup.exe' && !verifyTauriSignature(bytes, updater.platforms['windows-x86_64'].signature)) throw Error('Invalid Tauri signature')
}
VERIFY
mkdir -p "$STAGE/previous"
for name in "${FILES[@]}"; do
  if [ -f "$DOWNLOADS/$name" ] && [ ! -e "$STAGE/previous/$name" ]; then
    ln "$DOWNLOADS/$name" "$STAGE/previous/$name"
  fi
  chmod 0644 "$STAGE/$name"
done
if [ -s "$STAGE/tarnveil-store.apk" ]; then
  chmod 0644 "$STAGE/tarnveil-store.apk"
  mv -f "$STAGE/tarnveil-store.apk" "$DOWNLOADS/tarnveil-$VERSION-store.apk"
fi
for name in "${FILES[@]}"; do
  mv -f "$STAGE/$name" "$DOWNLOADS/$name"
done
date -Iseconds > "$STAGE/PUBLISHED_AT"
echo "-- Release $VERSION: APK and Windows installers published; previous files retained in $STAGE/previous"

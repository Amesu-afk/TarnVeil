#!/usr/bin/env bash
# Build TarnMedia for Linux, install it atomically and verify the dark launch.
# Run from Git Bash on the development PC.
set -euo pipefail

SSH_KEY=~/.ssh/rudiscord_deploy
HOST=root@195.209.208.54
SITE=https://tarnveil.ru
ROOT=$(cd "$(dirname "$0")/.." && pwd)

fail() { echo "!! TarnMedia deploy: $*" >&2; exit 1; }

GO_BIN=$(command -v go || true)
if [ -z "$GO_BIN" ] && [ -x "/c/Program Files/Go/bin/go.exe" ]; then
  GO_BIN="/c/Program Files/Go/bin/go.exe"
fi
[ -n "$GO_BIN" ] || fail "Go toolchain was not found"
export GOCACHE=${GOCACHE:-"$ROOT/tmp/go-build"}
mkdir -p "$GOCACHE"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo "== [1/4] Go tests, vet and Linux build =="
(cd "$ROOT/tarnmedia" && "$GO_BIN" test ./... && "$GO_BIN" vet ./...)
(cd "$ROOT/tarnmedia" && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 "$GO_BIN" build -buildvcs=false -trimpath -ldflags="-s -w" -o "$TMP/tarnmedia" ./cmd/tarnmedia)

echo "== [2/4] Upload binary and production units =="
scp -i "$SSH_KEY" "$TMP/tarnmedia" "$ROOT/deploy/systemd/tarnmedia.service" "$ROOT/deploy/tarnmedia-setup.sh" "$HOST:/tmp/"

echo "== [3/4] Atomic install and service setup =="
ssh -i "$SSH_KEY" "$HOST" 'set -euo pipefail
install -o root -g root -m 0755 /tmp/tarnmedia /usr/local/bin/tarnmedia.new
mv /usr/local/bin/tarnmedia.new /usr/local/bin/tarnmedia
install -o root -g root -m 0644 /tmp/tarnmedia.service /etc/systemd/system/tarnmedia.service
install -o root -g root -m 0755 /tmp/tarnmedia-setup.sh /opt/voxgrid/deploy/tarnmedia-setup.sh
bash /opt/voxgrid/deploy/tarnmedia-setup.sh
systemctl restart tarnmedia'

echo "== [4/4] Health, WSS route, TURN and stability =="
sleep 3
curl -fsS "$SITE/media-sfu/health" | grep -q '"status":"ok"' || fail "public TarnMedia health failed"
echo "-- public health: ok"
ssh -i "$SSH_KEY" "$HOST" 'set -e
curl -fsS http://127.0.0.1:8089/ready | grep -q status.:.ready
curl -fsS http://127.0.0.1:8089/metrics | grep -q tarnmedia_ready
systemctl is-active --quiet tarnmedia
systemctl is-active --quiet coturn
ss -H -lun | grep -q :3478
echo "-- remote ready/metrics/TURN: ok"'
sleep 5
ssh -i "$SSH_KEY" "$HOST" 'systemctl is-active --quiet tarnmedia && systemctl is-active --quiet coturn'
echo "-- services stable after 5s: ok"
echo "== TarnMedia is live in dark-launch mode; enable only a canary room next. =="

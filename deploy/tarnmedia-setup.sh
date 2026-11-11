#!/usr/bin/env bash
# First-time production setup for TarnMedia and coturn. Run as root on the VPS.
set -euo pipefail

APP=/opt/voxgrid
SERVER_ENV="$APP/server/.env"
MEDIA_ENV=/etc/tarnmedia.env
PUBLIC_IP=${TARNMEDIA_PUBLIC_IP_OVERRIDE:-195.209.208.54}
DOMAIN=${TARNMEDIA_DOMAIN_OVERRIDE:-tarnveil.ru}

fail() { echo "!! TarnMedia setup: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run this script as root"
[ -x /usr/local/bin/tarnmedia ] || fail "/usr/local/bin/tarnmedia is missing"
[ -f "$SERVER_ENV" ] || fail "$SERVER_ENV is missing"

read_env() {
  local file=$1 name=$2
  [ -f "$file" ] || return 0
  sed -n "s/^${name}=//p" "$file" | tail -1 | sed 's/^"//; s/"$//'
}

set_env() {
  local file=$1 name=$2 value=$3
  touch "$file"
  if grep -q "^${name}=" "$file"; then
    sed -i "s|^${name}=.*|${name}=${value}|" "$file"
  else
    printf '%s=%s\n' "$name" "$value" >> "$file"
  fi
}

secret_value() {
  local name=$1 current
  current=$(read_env "$MEDIA_ENV" "$name")
  [ -n "$current" ] || current=$(read_env "$SERVER_ENV" "$name")
  [ -n "$current" ] || current=$(openssl rand -hex 32)
  [ "${#current}" -ge 32 ] || fail "$name must contain at least 32 characters"
  printf '%s' "$current"
}

JWT_SECRET=$(secret_value TARNMEDIA_JWT_SECRET)
CONTROL_SECRET=$(secret_value TARNMEDIA_CONTROL_SECRET)
TURN_SECRET=$(secret_value TARNMEDIA_TURN_SECRET)

id tarnmedia >/dev/null 2>&1 || useradd --system --home /nonexistent --shell /usr/sbin/nologin tarnmedia

touch "$MEDIA_ENV"
set_env "$MEDIA_ENV" TARNMEDIA_ADDR 127.0.0.1:8088
set_env "$MEDIA_ENV" TARNMEDIA_CONTROL_ADDR 127.0.0.1:8089
set_env "$MEDIA_ENV" TARNMEDIA_JWT_SECRET "$JWT_SECRET"
set_env "$MEDIA_ENV" TARNMEDIA_CONTROL_SECRET "$CONTROL_SECRET"
set_env "$MEDIA_ENV" TARNMEDIA_AUTH_URL http://127.0.0.1:3001/internal/tarnmedia/validate
set_env "$MEDIA_ENV" TARNMEDIA_ALLOWED_ORIGINS "https://$DOMAIN,https://www.$DOMAIN,https://localhost,http://tauri.localhost,http://127.0.0.1:5173,http://localhost:5173"
set_env "$MEDIA_ENV" TARNMEDIA_PUBLIC_IP "$PUBLIC_IP"
set_env "$MEDIA_ENV" TARNMEDIA_UDP_MIN 42000
set_env "$MEDIA_ENV" TARNMEDIA_UDP_MAX 42100
set_env "$MEDIA_ENV" TARNMEDIA_MAX_PEERS_PER_ROOM 25
chown root:tarnmedia "$MEDIA_ENV"
chmod 640 "$MEDIA_ENV"

set_env "$SERVER_ENV" TARNMEDIA_PUBLIC_URL "wss://$DOMAIN/media-sfu/v1/ws"
set_env "$SERVER_ENV" TARNMEDIA_JWT_SECRET "$JWT_SECRET"
set_env "$SERVER_ENV" TARNMEDIA_CONTROL_URL http://127.0.0.1:8089
set_env "$SERVER_ENV" TARNMEDIA_CONTROL_SECRET "$CONTROL_SECRET"
set_env "$SERVER_ENV" TARNMEDIA_TURN_URLS "turn:$DOMAIN:3478?transport=udp,turn:$DOMAIN:3478?transport=tcp"
set_env "$SERVER_ENV" TARNMEDIA_TURN_SECRET "$TURN_SECRET"
chmod 600 "$SERVER_ENV"

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq coturn >/dev/null

# TURN peers are callers and their remote candidates, not this VPS. Do not set
# coturn allowed-peer-ip to PUBLIC_IP: that would block relaying to real users.
cat > /etc/turnserver.conf <<EOF
listening-port=3478
fingerprint
use-auth-secret
static-auth-secret=$TURN_SECRET
realm=$DOMAIN
server-name=$DOMAIN
external-ip=$PUBLIC_IP
min-port=51000
max-port=51999
stale-nonce=600
total-quota=1200
no-cli
no-tls
no-dtls
no-multicast-peers
no-loopback-peers
syslog
EOF
# The Debian unit runs as turnserver. A root-only config is silently ignored by
# coturn, which then starts with defaults instead of our authenticated TURN setup.
chown root:turnserver /etc/turnserver.conf
chmod 640 /etc/turnserver.conf
runuser -u turnserver -- test -r /etc/turnserver.conf || fail "coturn cannot read its configuration"
# Fail startup if a future deployment makes the config unreadable again.
install -d -m 0755 /etc/systemd/system/coturn.service.d
cat > /etc/systemd/system/coturn.service.d/10-require-config.conf <<'COTURN_UNIT'
[Service]
ExecStartPre=/usr/bin/test -r /etc/turnserver.conf
COTURN_UNIT
chmod 644 /etc/systemd/system/coturn.service.d/10-require-config.conf
if [ -f /etc/default/coturn ]; then
  if grep -q '^TURNSERVER_ENABLED=' /etc/default/coturn; then
    sed -i 's/^TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
  else
    printf '\nTURNSERVER_ENABLED=1\n' >> /etc/default/coturn
  fi
fi

command -v caddy >/dev/null 2>&1 || fail "Caddy is not installed"
grep -q 'BEGIN tarnmedia' /etc/caddy/Caddyfile || fail "Caddy has no TarnMedia route; run deploy/setup.sh or add the managed handle_path /media-sfu/* block first"
caddy validate --config /etc/caddy/Caddyfile

if command -v ufw >/dev/null 2>&1; then
  ufw allow 3478/tcp >/dev/null
  ufw allow 3478/udp >/dev/null
  ufw allow 42000:42100/udp >/dev/null
  ufw allow 51000:51999/udp >/dev/null
fi

systemctl daemon-reload
systemctl enable coturn >/dev/null
systemctl restart coturn
systemctl enable tarnmedia >/dev/null
systemctl restart tarnmedia
systemctl reload caddy

AUTH_STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:3001/internal/tarnmedia/validate \
  -H "Authorization: Bearer $CONTROL_SECRET" -H 'Content-Type: application/json' -d '{}')
[ "$AUTH_STATUS" = 400 ] || fail "TarnMedia session validation endpoint is not ready (HTTP $AUTH_STATUS)"
curl -fsS http://127.0.0.1:8088/health >/dev/null
curl -fsS http://127.0.0.1:8089/ready >/dev/null
echo "TarnMedia setup complete."

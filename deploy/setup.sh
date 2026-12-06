#!/usr/bin/env bash
# First-time production bootstrap for TarnVeil. It deliberately refuses to
# invent a SQLite database or overwrite an unrelated Caddy configuration.
set -euo pipefail

APP=${TARNVEIL_APP_DIR:-/opt/voxgrid}
DOMAIN=${TARNVEIL_DOMAIN:-tarnveil.ru}
SERVER_ENV="$APP/server/.env"
CADDYFILE=/etc/caddy/Caddyfile
CADDY_MARKER='# Managed by TarnVeil setup'

fail() { echo "!! TarnVeil setup: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run this script as root"
[ -d "$APP/server" ] || fail "$APP/server is missing"
[ -d "$APP/client" ] || fail "$APP/client is missing"
[ -d "$APP/tarnmedia" ] || fail "$APP/tarnmedia is missing"
[ -f "$SERVER_ENV" ] || fail "create $SERVER_ENV from server/.env.example and configure PostgreSQL first"
command -v node >/dev/null 2>&1 || fail "Node.js is required"
command -v npm >/dev/null 2>&1 || fail "npm is required"
command -v go >/dev/null 2>&1 || fail "Go is required to build TarnMedia"

database_url=$(sed -n 's/^DATABASE_URL=//p' "$SERVER_ENV" | tail -1 | sed 's/^"//; s/"$//')
case "$database_url" in
  postgresql://*|postgres://*) ;;
  *) fail "DATABASE_URL in $SERVER_ENV must point to PostgreSQL; SQLite is unsupported" ;;
esac

echo "== [1/6] Server and web build =="
cd "$APP/server"
npm ci --no-audit --no-fund
npx prisma generate
npx prisma migrate deploy
LEGACY_ADMIN_USERS=$(sed -n 's/^ADMIN_USERS=//p' "$SERVER_ENV" | tail -1 | sed 's/^"//; s/"$//')
if [ -n "$LEGACY_ADMIN_USERS" ]; then
  npm run admin:bootstrap -- --from-legacy-admin-users --apply
  sed -i '/^ADMIN_USERS=/d' "$SERVER_ENV"
fi
npm run build

cd "$APP/client"
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
npm run build

echo "== [2/6] TarnMedia binary and systemd unit =="
id tarnmedia >/dev/null 2>&1 || useradd --system --home /nonexistent --shell /usr/sbin/nologin tarnmedia
media_binary=$(mktemp)
trap 'rm -f "$media_binary"' EXIT
cd "$APP/tarnmedia"
CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$media_binary" ./cmd/tarnmedia
install -o root -g tarnmedia -m 0750 "$media_binary" /usr/local/bin/tarnmedia
install -o root -g root -m 0644 "$APP/deploy/systemd/tarnmedia.service" /etc/systemd/system/tarnmedia.service
systemctl daemon-reload

echo "== [3/6] Caddy with the public TarnMedia route =="
caddy_was_present=0
if command -v caddy >/dev/null 2>&1; then
  caddy_was_present=1
else
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq gnupg curl debian-keyring debian-archive-keyring apt-transport-https
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -qq
  apt-get install -y -qq caddy
fi

if [ -s "$CADDYFILE" ] && ! grep -Fq "$CADDY_MARKER" "$CADDYFILE" && [ "$caddy_was_present" = 1 ] && [ "${TARNVEIL_OVERWRITE_CADDY:-0}" != 1 ]; then
  fail "$CADDYFILE belongs to another configuration. Review it and rerun with TARNVEIL_OVERWRITE_CADDY=1 only if replacing it is intended"
fi
if [ -f "$CADDYFILE" ] && ! grep -Fq "$CADDY_MARKER" "$CADDYFILE"; then
  cp -a "$CADDYFILE" "$CADDYFILE.before-tarnveil.$(date +%Y%m%d%H%M%S)"
fi
cat > "$CADDYFILE" <<EOF
$CADDY_MARKER
www.$DOMAIN {
    redir https://$DOMAIN{uri} permanent
}

$DOMAIN {
    encode zstd gzip
    # BEGIN tarnmedia
    handle_path /media-sfu/* {
        reverse_proxy 127.0.0.1:8088
    }
    # END tarnmedia
    handle {
        reverse_proxy 127.0.0.1:3001
    }
}
EOF
caddy validate --config "$CADDYFILE"
systemctl enable --now caddy

echo "== [4/6] API process =="
cd "$APP/server"
# Прод-режим: без NODE_ENV=production сервер работает как dev и молча включает
# небезопасные дефолты (см. server/src/lib/auth.ts, app.ts, mediaSessions.ts).
grep -Eq '^NODE_ENV=' "$SERVER_ENV" || printf '\nNODE_ENV=production\n' >> "$SERVER_ENV"
export NODE_ENV=production
# API работает от отдельного пользователя под systemd — не от root и не под
# PM2: RCE в приложении тогда не равен root на VPS (как у TarnMedia выше).
id tarnveil >/dev/null 2>&1 || useradd --system --home /nonexistent --shell /usr/sbin/nologin tarnveil
mkdir -p "$APP/server/uploads" "$APP/server/downloads" "$APP/server/dfn3" "$APP/server/gtcrn" "$APP/server/smartnet" "$APP/server/emoji-cache" "$APP/server/preview-cache"
chown -R tarnveil:tarnveil "$APP/server/uploads" "$APP/server/emoji-cache" "$APP/server/preview-cache"
chown tarnveil:tarnveil "$SERVER_ENV"
chmod 600 "$SERVER_ENV"
install -o root -g root -m 0644 "$APP/deploy/systemd/tarnveil-api.service" /etc/systemd/system/tarnveil-api.service
# Одноразовая миграция существующего сервера с root-PM2 на systemd-юзер.
if command -v pm2 >/dev/null 2>&1 && pm2 describe voxgrid >/dev/null 2>&1; then
  echo "-- снимаю прежний root PM2 процесс voxgrid"
  pm2 delete voxgrid >/dev/null 2>&1 || true
  pm2 save >/dev/null 2>&1 || true
  pm2 kill >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/pm2-root.service
fi
systemctl daemon-reload
systemctl enable tarnveil-api >/dev/null 2>&1 || true
systemctl restart tarnveil-api

echo "== [5/6] TarnMedia and coturn =="
TARNMEDIA_DOMAIN_OVERRIDE="$DOMAIN" bash "$APP/deploy/tarnmedia-setup.sh"

echo "== [6/6] Local smoke checks =="
curl -fsS http://127.0.0.1:3001/health >/dev/null
curl -fsS http://127.0.0.1:8088/health >/dev/null
systemctl is-active --quiet tarnmedia
if command -v ufw >/dev/null 2>&1; then
  ufw allow 22 >/dev/null || true
  ufw allow 80 >/dev/null || true
  ufw allow 443 >/dev/null || true
fi

echo "ALL_DONE -> https://$DOMAIN"
echo "Before using /admin, assign the immutable DB role once:"
echo "  cd $APP/server && npm run admin:bootstrap -- --id <User.id> --apply"

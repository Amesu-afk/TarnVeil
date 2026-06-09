#!/usr/bin/env bash
# Развёртывание RuDiscord на сервере. Предполагает: код в /opt/rudiscord, Node установлен.
set -e
export DEBIAN_FRONTEND=noninteractive
APP=/opt/rudiscord
DOMAIN=89.169.4.34.sslip.io

echo "== [1/6] Зависимости сервера =="
cd "$APP/server"
npm install --no-audit --no-fund

echo "== [2/6] Файл .env =="
if [ ! -f .env ]; then
  printf 'DATABASE_URL="file:./dev.db"\nJWT_SECRET="%s"\nPORT=3001\n' "$(openssl rand -hex 32)" > .env
  echo "  .env создан (секрет сгенерирован на сервере)"
else
  echo "  .env уже есть — оставляю как есть"
fi

echo "== [3/6] База данных (Prisma) =="
npx --yes prisma migrate deploy
npx --yes prisma generate
npm run db:seed || echo "  (сид пропущен)"

echo "== [4/6] Сборка веб-клиента =="
cd "$APP/client"
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm install --no-audit --no-fund
npm run build

echo "== [5/6] Запуск под pm2 (24/7) =="
npm install -g pm2 >/dev/null 2>&1
cd "$APP/server"
pm2 delete rudiscord >/dev/null 2>&1 || true
pm2 start npm --name rudiscord -- run serve
pm2 save >/dev/null 2>&1
pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true

echo "== [6/6] HTTPS (Caddy) + файрвол =="
if ! command -v caddy >/dev/null 2>&1; then
  apt-get install -y gnupg curl debian-keyring debian-archive-keyring apt-transport-https >/dev/null
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update >/dev/null
  apt-get install -y caddy >/dev/null
fi
printf '%s {\n    reverse_proxy 127.0.0.1:3001\n}\n' "$DOMAIN" > /etc/caddy/Caddyfile
systemctl restart caddy
ufw allow 22 >/dev/null 2>&1 || true
ufw allow 80 >/dev/null 2>&1 || true
ufw allow 443 >/dev/null 2>&1 || true
yes | ufw enable >/dev/null 2>&1 || true

echo "ALL_DONE -> https://$DOMAIN"

#!/usr/bin/env bash
# Деплой TarnVeil на VPS одним скриптом + смоук-тест после.
# Запускать ИЗ GIT-BASH на ПК (не из PowerShell — тот ломает пайп git archive | ssh):
#   bash deploy/deploy.sh            — задеплоить текущий HEAD
#   bash deploy/deploy.sh --dirty-ok — разрешить незакоммиченные изменения (деплоится всё равно HEAD!)
#
# Что делает: локальный тайпчек + серверные тесты → git archive на сервер → npm install + build сервера →
# миграции (только если есть неприменённые: stop pm2 → бэкап → migrate deploy) →
# build клиента → pm2 restart → смоук-тест (health, статика, 401 на закрытом роуте,
# отсутствие рестарт-лупа).
set -euo pipefail

SSH_KEY=~/.ssh/rudiscord_deploy
HOST=root@138.16.186.206
APP=/opt/voxgrid
SITE=https://tarnveil.ru
ROOT=$(cd "$(dirname "$0")/.." && pwd)

fail() { echo "!! ОШИБКА: $*" >&2; exit 1; }

# --- 0. Незакоммиченное не деплоится — предупреждаем заранее, а не после ---
if [ "${1:-}" != "--dirty-ok" ] && [ -n "$(git -C "$ROOT" status --porcelain)" ]; then
  git -C "$ROOT" status --short
  fail "есть незакоммиченные изменения (деплоится HEAD, они НЕ попадут). Закоммить или запусти с --dirty-ok"
fi
COMMIT=$(git -C "$ROOT" rev-parse --short HEAD)
echo "== Деплой коммита $COMMIT на $SITE =="

echo "== [1/5] Локальные проверки типов и тесты =="
(cd "$ROOT/server" && npm run typecheck)
(cd "$ROOT/client" && npx tsc --noEmit -p tsconfig.json)
if [ "${SERVER_TESTS_ALREADY_PASSED:-0}" = "1" ]; then
  echo "-- Полный server test пропущен: для текущего HEAD уже подтверждён отдельным изолированным прогоном"
else
  (cd "$ROOT/server" && npm test)
fi

echo "== [2/5] Код на сервер (git archive) =="
git -C "$ROOT" archive --format=tar HEAD | ssh -i "$SSH_KEY" "$HOST" "tar xf - -C $APP"
git -C "$ROOT" rev-parse HEAD | ssh -i "$SSH_KEY" "$HOST" "cat > $APP/DEPLOYED_COMMIT"

echo "== [3/5] Сборка и миграции на сервере =="
ssh -i "$SSH_KEY" "$HOST" bash -s <<'REMOTE'
set -euo pipefail
APP=/opt/voxgrid

# git archive с Windows отдаёт скрипты с CRLF — чинит и себя на будущее, и cron-бэкап
sed -i 's/\r$//' "$APP"/deploy/*.sh

cd "$APP/server"
# ci, не install: ставим ровно то, что в package-lock (воспроизводимо, без тихих апгрейдов)
npm ci --no-audit --no-fund
npm run build

# Миграции: PostgreSQL умеет DDL на живую, но stop → бэкап → migrate оставлен намеренно —
# схема меняется без запросов приложения поверх, а бэкап гарантированно свежий
STATUS=$(npx prisma migrate status 2>&1 || true)
if echo "$STATUS" | grep -q "Database schema is up to date"; then
  echo "-- Миграции: схема актуальна, пропускаю"
elif echo "$STATUS" | grep -q "have not yet been applied"; then
  echo "-- Миграции: есть неприменённые — stop pm2 → бэкап → migrate deploy"
  pm2 stop voxgrid
  bash "$APP/deploy/backup.sh"
  npx prisma migrate deploy
  npx prisma generate
else
  echo "!! prisma migrate status вернул неожиданное состояние:"
  echo "$STATUS"
  exit 1
fi

cd "$APP/client"
ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
npm run build

pm2 restart voxgrid --update-env
REMOTE

echo "== [4/5] Смоук-тест =="
sleep 4

HEALTH=$(curl -fsS "$SITE/health" || true)
echo "$HEALTH" | grep -q '"status":"ok"' || fail "/health не ok: $HEALTH"
echo "-- /health: ok"

ASSET=$(curl -fsS "$SITE/" | grep -o '/assets/index-[^"]*\.js' | head -1)
[ -n "$ASSET" ] || fail "в index.html не найден основной бандл (клиент не собрался?)"
ACODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE$ASSET")
[ "$ACODE" = 200 ] || fail "бандл $ASSET отдаёт $ACODE (index.html ссылается на несуществующий файл?)"
echo "-- статика: index.html -> $ASSET (200)"

MECODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/auth/me")
[ "$MECODE" = 401 ] || fail "/auth/me без токена должен отдавать 401, получили $MECODE"
echo "-- API: /auth/me без токена -> 401 (роуты живы)"

echo "== [5/5] Стабильность процесса (нет рестарт-лупа) =="
R1=$(ssh -i "$SSH_KEY" "$HOST" "pm2 jlist" | grep -o '"restart_time":[0-9]*' | head -1)
sleep 5
R2=$(ssh -i "$SSH_KEY" "$HOST" "pm2 jlist" | grep -o '"restart_time":[0-9]*' | head -1)
[ "$R1" = "$R2" ] || fail "restart-счётчик растёт ($R1 -> $R2) — процесс падает и перезапускается"
echo "-- pm2: $R1, стабилен"
echo "-- последние строки error-лога (глазами, должно быть пусто):"
ssh -i "$SSH_KEY" "$HOST" "pm2 logs voxgrid --err --lines 5 --nostream" | tail -6

echo "== ГОТОВО: коммит $COMMIT задеплоен и проверен =="

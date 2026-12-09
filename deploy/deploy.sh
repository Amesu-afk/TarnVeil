#!/usr/bin/env bash
# Деплой TarnVeil на VPS одним скриптом + смоук-тест после.
# Запускать ИЗ GIT-BASH на ПК (не из PowerShell — тот ломает пайп git archive | ssh):
#   bash deploy/deploy.sh            — задеплоить текущий HEAD
#   bash deploy/deploy.sh --dirty-ok — разрешить незакоммиченные изменения (деплоится всё равно HEAD!)
#   RELEASE_ARTIFACTS_VERSION=3.3.0 bash deploy/deploy.sh — опубликовать заранее
#     загруженные в server/downloads/.release-3.3.0 установщики вместе с сайтом
#   SERVER_ONLY_DEPLOY=1 bash deploy/deploy.sh — обновить API без пересборки
#     клиента, загрузки аудиоресурсов и перезапуска TarnMedia
#
# Что делает: локальный тайпчек + серверные/Go-тесты → git archive в staging на сервере →
# сборка сервера и клиента в staging → синхронизация кода и атомарные свапы артефактов →
# миграции (только если есть неприменённые: stop API → бэкап → migrate deploy) →
# restart API (systemd) + обновление TarnMedia → смоук-тест (health, SFU, статика,
# 401 на закрытом роуте, отсутствие рестарт-лупа).
set -euo pipefail

SSH_KEY=~/.ssh/rudiscord_deploy
HOST=root@195.209.208.54
APP=/opt/voxgrid
SITE=https://tarnveil.ru
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GIT_ROOT=$(git -C "$ROOT" rev-parse --show-toplevel)

fail() { echo "!! ОШИБКА: $*" >&2; exit 1; }
RELEASE_VERSION=${RELEASE_ARTIFACTS_VERSION:-}
[[ -z "$RELEASE_VERSION" || "$RELEASE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "неверная RELEASE_ARTIFACTS_VERSION"
SERVER_ONLY=${SERVER_ONLY_DEPLOY:-0}
[[ "$SERVER_ONLY" = 0 || "$SERVER_ONLY" = 1 ]] || fail "неверная SERVER_ONLY_DEPLOY"
[[ "$SERVER_ONLY" = 0 || -z "$RELEASE_VERSION" ]] || fail "публикация установщиков требует полного деплоя"

# --- 0. Незакоммиченное не деплоится — предупреждаем заранее, а не после ---
if [ "${1:-}" != "--dirty-ok" ] && [ -n "$(git -C "$ROOT" status --porcelain)" ]; then
  git -C "$ROOT" status --short
  fail "есть незакоммиченные изменения (деплоится HEAD, они НЕ попадут). Закоммить или запусти с --dirty-ok"
fi
DEPLOY_COMMIT=$(git -C "$ROOT" rev-parse --verify "${DEPLOY_REF:-HEAD}^{commit}")
COMMIT=$(git -C "$ROOT" rev-parse --short "$DEPLOY_COMMIT")
echo "== Деплой коммита $COMMIT на $SITE =="

# Проверки ниже гоняются по рабочей копии (HEAD), а на сервер уезжает git archive
# $DEPLOY_COMMIT. При откате через DEPLOY_REF это разные деревья: на прод ушёл бы
# код, который никто не проверял. Если отличаются проверяемые каталоги — требуем
# явного разрешения, а не тихо выкатываем непроверенное.
if [ "$DEPLOY_COMMIT" != "$(git -C "$GIT_ROOT" rev-parse HEAD)" ] \
   && [ "${ALLOW_UNVERIFIED_DEPLOY_REF:-0}" != 1 ] \
   && ! git -C "$GIT_ROOT" diff --quiet "$DEPLOY_COMMIT" HEAD -- server client tarnmedia; then
  fail "DEPLOY_REF=$COMMIT: server/client/tarnmedia отличаются от проверяемого HEAD. Проверь именно этот коммит или разреши явно: ALLOW_UNVERIFIED_DEPLOY_REF=1"
fi

# Рантайм onnxruntime намеренно не лежит в Git и не входит в установщики. Без него
# «Умное» шумоподавление молча откатится на браузерное, поэтому релиз не должен
# продолжаться с пустой папкой ассетов.
# Папка исторически называется gtcrn-assets, но теперь содержит только рантайм
# onnxruntime: каскад GTCRN удалён, SmartNet берёт отсюда /gtcrn/ort/.
ORT_ASSETS="$ROOT/client/gtcrn-assets"
for asset in \
  ort/ort-wasm-simd-threaded.mjs \
  ort/ort-wasm-simd-threaded.wasm \
  ort/ort-wasm-simd-threaded.wasm.br; do
  [ -f "$ORT_ASSETS/$asset" ] || fail "нет $ORT_ASSETS/$asset; запусти npm --prefix client run gtcrn:assets"
done

# Наша модель — тоже вне git, и она ЕДИНСТВЕННОЕ, чем работает режим по умолчанию.
# Имя берём из клиента, чтобы смена чекпоинта не разошлась с тем, что уезжает на сервер.
SMARTNET_ASSETS="$ROOT/client/smartnet-assets"
SMARTNET_MODEL=$(grep -oE "SMARTNET_MODEL = '[^']+'" "$ROOT/client/src/lib/audio/smartnet.ts" | head -1 | cut -d"'" -f2)
SMARTNET_VAD_MODEL=$(grep -oE "SMARTNET_VAD_MODEL = '[^']+'" "$ROOT/client/src/lib/audio/smartnetPauseRuntime.ts" | head -1 | cut -d"'" -f2)
[ -n "$SMARTNET_MODEL" ] || fail "не удалось прочитать SMARTNET_MODEL из client/src/lib/audio/smartnet.ts"
[ -f "$SMARTNET_ASSETS/$SMARTNET_MODEL.onnx" ]   || fail "нет $SMARTNET_ASSETS/$SMARTNET_MODEL.onnx — «Умное» шумоподавление на проде не заработает"
SMARTNET_CONTRACT="$SMARTNET_ASSETS/$SMARTNET_MODEL.json"
[ -f "$SMARTNET_CONTRACT" ] || fail "нет $SMARTNET_CONTRACT — контракт SmartNet не проверен"
[ -n "$SMARTNET_VAD_MODEL" ] && [ -f "$SMARTNET_ASSETS/$SMARTNET_VAD_MODEL.onnx" ] || fail "нет закреплённой VAD-модели для защиты речи"
# Pin the two accepted artifacts before any upload; never replace v54 in place.
SMARTNET_EXPECTED_SHA=$(node -e "const fs=require('node:fs');const c=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));if(c.model!=='$SMARTNET_MODEL'||c.file!=='$SMARTNET_MODEL.onnx')process.exit(2);process.stdout.write(c.sha256)" "$SMARTNET_CONTRACT") || fail "некорректный контракт SmartNet"
[ "$SMARTNET_EXPECTED_SHA" = 622fcdf43682d3d6a2562360e76a85888e350d391112750ec8a16a9aaeb71d13 ] || fail "неожиданный SHA в контракте SmartNet"
[ "$(sha256sum "$SMARTNET_ASSETS/$SMARTNET_MODEL.onnx" | cut -d' ' -f1)" = "$SMARTNET_EXPECTED_SHA" ] || fail "неожиданные веса SmartNet clicks-v1"
[ "$(sha256sum "$SMARTNET_ASSETS/$SMARTNET_VAD_MODEL.onnx" | cut -d' ' -f1)" = 1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3 ] || fail "неожиданные веса Silero VAD"
echo "-- модель шумоподавления: $SMARTNET_MODEL ($(du -h "$SMARTNET_ASSETS/$SMARTNET_MODEL.onnx" | cut -f1))"

echo "== [1/6] Локальные проверки типов и тесты =="
(cd "$ROOT/server" && npm run typecheck)
if [ "$SERVER_ONLY" = 0 ]; then
(cd "$ROOT/client" && npm run typecheck)
(cd "$ROOT/client" && npm run i18n:check-en)
(cd "$ROOT/client" && npm test)
(cd "$ROOT/tarnmedia" && go test ./...)
fi
if [ "${SERVER_TESTS_ALREADY_PASSED:-0}" = "1" ]; then
  echo "-- Полный server test пропущен: для текущего HEAD уже подтверждён отдельным изолированным прогоном"
else
  (cd "$ROOT/server" && npm test)
fi

echo "== [2/6] Сборка Linux-бинарника TarnMedia =="
if [ "$SERVER_ONLY" = 0 ]; then
BUILD_DIR=$(mktemp -d "${TMPDIR:-/tmp}/tarnveil-deploy.XXXXXX")
MEDIA_BINARY=$(mktemp "${TMPDIR:-/tmp}/tarnmedia-linux-amd64.XXXXXX")
TMP_PARENT=$(cd "${TMPDIR:-/tmp}" && pwd -P)
BUILD_PARENT=$(cd "$(dirname "$BUILD_DIR")" && pwd -P)
[ "$BUILD_PARENT" = "$TMP_PARENT" ] && [[ "$(basename "$BUILD_DIR")" == tarnveil-deploy.* ]] || fail "неожиданный временный каталог сборки"
trap 'rm -rf "$BUILD_DIR"; rm -f "$MEDIA_BINARY"' EXIT
git -C "$GIT_ROOT" archive --format=tar "$DEPLOY_COMMIT" | tar -xf - -C "$BUILD_DIR"
(cd "$BUILD_DIR/tarnmedia" && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$MEDIA_BINARY" ./cmd/tarnmedia)
else
  echo "-- API-only: клиент и TarnMedia уже опубликованы, сборка не требуется"
fi

echo "== [3/6] Код и TarnMedia на сервер =="
# Распаковываем в staging внутри $APP (тот же ФС — rename'ы свапов атомарны):
# живой каталог до успешной сборки в staging не трогаем вовсе.
git -C "$GIT_ROOT" archive --format=tar "$DEPLOY_COMMIT" | ssh -i "$SSH_KEY" "$HOST" "rm -rf $APP/.staging && mkdir -p $APP/.staging && tar xf - -C $APP/.staging"
# git archive копирует новые файлы, но НЕ удаляет убранные из git — шлём список актуально
# отслеживаемых, чтобы сервер снёс орфаны под src/ до сборки (см. remote-часть ниже).
git -C "$GIT_ROOT" ls-tree -r --name-only "$DEPLOY_COMMIT" | ssh -i "$SSH_KEY" "$HOST" "cat > $APP/.tracked-files"
if [ "$SERVER_ONLY" = 0 ]; then
scp -i "$SSH_KEY" "$MEDIA_BINARY" "$HOST:/usr/local/bin/.tarnmedia.new"
# Ассеты живут вне git archive, но являются обязательной частью этого релиза.
# Рантайм onnxruntime — единственное, что осталось от прежней папки GTCRN.
# Распаковываем во временный каталог и переносим файлы по одному rename'ом:
# tar поверх живого файла дал бы окну запросов обрезанный wasm/модель на время записи.
tar -cf - -C "$ORT_ASSETS" ort | ssh -i "$SSH_KEY" "$HOST" "mkdir -p $APP/server/gtcrn/ort $APP/server/.assets-new/gtcrn && tar xf - -C $APP/server/.assets-new/gtcrn && for f in $APP/server/.assets-new/gtcrn/ort/*; do [ -f \"\$f\" ] && mv -f \"\$f\" $APP/server/gtcrn/ort/; done; rm -rf $APP/server/.assets-new"
# Только текущий чекпоинт: в папке лежат все прежние (177 МБ), на сервере нужен один.
tar -cf - -C "$SMARTNET_ASSETS" "$SMARTNET_MODEL.onnx" "$SMARTNET_MODEL.json" "$SMARTNET_VAD_MODEL.onnx" | ssh -i "$SSH_KEY" "$HOST" "mkdir -p $APP/server/smartnet $APP/server/.assets-new/smartnet && tar xf - -C $APP/server/.assets-new/smartnet && for f in $APP/server/.assets-new/smartnet/*; do [ -f \"\$f\" ] && mv -f \"\$f\" $APP/server/smartnet/; done; rm -rf $APP/server/.assets-new"
fi

echo "== [4/6] Сборка, миграции и рестарт на сервере =="
ssh -i "$SSH_KEY" "$HOST" "TARNVEIL_RELEASE_VERSION='$RELEASE_VERSION' TARNVEIL_DEPLOY_SERVER_ONLY='$SERVER_ONLY' TARNVEIL_DEPLOY_COMMIT='$DEPLOY_COMMIT' bash -s" <<'REMOTE'
set -euo pipefail
APP=/opt/voxgrid
STAGING="$APP/.staging"

# Прод обязан работать с NODE_ENV=production: код содержит fail-closed гарды,
# которые срабатывают только в production (отказ старта без JWT_SECRET/DM_ENC_KEY,
# запрет localhost-origins в CORS, запрет ws:// для сигналинга). Без этой переменной
# сервер — это dev-сборка, которая молча включает небезопасные дефолты.
export NODE_ENV=production
if ! grep -Eq '^NODE_ENV=production' "$APP/server/.env"; then
  printf '\nNODE_ENV=production\n' >> "$APP/server/.env"
fi

# API работает под systemd-юзером tarnveil, а не PM2 от root: юнита нет —
# сначала миграция через deploy/setup.sh, деплой с PM2-раскладкой больше не поддержан.
test -f /etc/systemd/system/tarnveil-api.service || { echo "tarnveil-api.service is missing; run deploy/setup.sh first (миграция API с PM2 на systemd)" >&2; exit 1; }

# Архив уже распаковали в staging (шаг [3/6]). Живой каталог не трогаем, пока
# сборка в staging не доказала, что новый код собирается: сорвавшийся билд
# обязан оставлять прод на старом коде, а не на полураспакованном архиве.
test -d "$STAGING/server" || { echo "!! staging $STAGING не распаковался — останавливаюсь, живой каталог не тронут" >&2; exit 1; }

# .env и клиентские .env* вне git: сборке и миграциям в staging нужен тот же набор.
[ -f "$APP/server/.env" ] && cp -a "$APP/server/.env" "$STAGING/server/.env"
for envf in "$APP"/client/.env*; do
  [ -e "$envf" ] && cp -a "$envf" "$STAGING/client/"
done

# Сборка сервера — в staging (ci, не install: ровно lockfile, без тихих апгрейдов).
cd "$STAGING/server"
npm ci --no-audit --no-fund --include=dev
npm run build

# Клиент собираем тоже в staging и сразу в dist-next: живой dist при этом не тронут.
if [ "${TARNVEIL_DEPLOY_SERVER_ONLY:-0}" = 0 ]; then
  cd "$STAGING/client"
  ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund --include=dev
  rm -rf dist-next
  npx vite build --outDir dist-next --emptyOutDir
fi

# Сборки доказаны — синхронизируем код в живой каталог одним tar-пайпом.
# Рантайм-каталоги вне git (uploads, downloads, dfn3, gtcrn, smartnet,
# emoji-cache, preview-cache), .env, dist и node_modules в список не входят
# и не трогаются; собранное ниже поменяется rename'ами.
cd "$STAGING"
tar cf - server/src server/test server/prisma server/scripts server/package.json server/package-lock.json server/tsconfig.json client/src client/package.json client/package-lock.json client/index.html client/public client/vite.config.ts deploy | tar xf - -C "$APP"

# git archive с Windows отдаёт скрипты с CRLF — чинит и себя на будущее, и cron-бэкап
sed -i 's/\r$//' "$APP"/deploy/*.sh

# Орфаны: git archive не удаляет то, что убрали из git. Крупный файл, разбитый на папку,
# оставляет старый файл рядом с новой директорией, и esbuild резолвит ./socket в ФАЙЛ
# socket.ts раньше папки socket/ — собирается старый код. Зеркалим исполняемые src/
# и серверные тесты по списку отслеживаемых файлов и лишь при непустом списке
# (пустой — ничего не трогаем).
if [ -s "$APP/.tracked-files" ]; then
  for tree in server/src server/test client/src; do
    [ -d "$APP/$tree" ] || continue
    while IFS= read -r -d '' f; do
      rel="${f#"$APP"/}"
      grep -qxF "$rel" "$APP/.tracked-files" || { echo "  орфан удалён: $rel"; rm -f "$f"; }
    done < <(find "$APP/$tree" -type f -print0)
  done
fi

# Собранное меняем атомарно: бандл — установкой во временное имя + rename поверх,
# node_modules — парой rename'ов. Старый процесс модули уже загрузил в память,
# рестарт будет после всех свапов и миграций; прежний node_modules лежит рядом
# до конца блока на случай разбора.
cd "$APP/server"
install -m 0644 "$STAGING/server/dist/index.js" dist/.index.js.new
mv dist/.index.js.new dist/index.js
if [ -f "$STAGING/server/dist/index.js.map" ]; then
  install -m 0644 "$STAGING/server/dist/index.js.map" dist/.index.js.map.new
  mv dist/.index.js.map.new dist/index.js.map
fi
rm -rf node_modules.prev
if [ -d node_modules ]; then mv node_modules node_modules.prev; fi
mv "$STAGING/server/node_modules" node_modules

printf '%s\n' "$TARNVEIL_DEPLOY_COMMIT" > "$APP/DEPLOYED_COMMIT"

# Миграции: PostgreSQL умеет DDL на живую, но stop → бэкап → migrate оставлен намеренно —
# схема меняется без запросов приложения поверх, а бэкап гарантированно свежий.
# Любой сбой после остановки API не должен оставлять прод лежать до ручного старта:
# trap возвращает процесс на любом set -e-фейле и подсказывает проверить логи.
RESTARTED=0
trap 'status=$?; if [ "$RESTARTED" = 0 ]; then echo "!! сбой деплоя после остановки API — возвращаю сервис, проверь логи" >&2; systemctl restart tarnveil-api >/dev/null 2>&1 || true; fi; exit $status' ERR
STATUS=$(npx prisma migrate status 2>&1 || true)
if echo "$STATUS" | grep -q "Database schema is up to date"; then
  echo "-- Миграции: схема актуальна, пропускаю"
elif echo "$STATUS" | grep -q "have not yet been applied"; then
  echo "-- Миграции: есть неприменённые — stop API → бэкап → migrate deploy"
  systemctl stop tarnveil-api
  bash "$APP/deploy/backup.sh"
  npx prisma migrate deploy
  npx prisma generate
else
  echo "!! prisma migrate status вернул неожиданное состояние:"
  echo "$STATUS"
  exit 1
fi

# The immutable role migration has a deliberately explicit one-time bridge for
# older installs. Do it before the API service starts the new code, then remove the mutable
# username list so it can never become an authorization source again.
LEGACY_ADMIN_USERS=$(sed -n 's/^ADMIN_USERS=//p' .env | tail -1 | sed 's/^"//; s/"$//')
if [ -n "$LEGACY_ADMIN_USERS" ]; then
  echo "-- Перенос legacy ADMIN_USERS в User.isGlobalAdmin"
  npm run admin:bootstrap -- --from-legacy-admin-users --apply
  sed -i '/^ADMIN_USERS=/d' .env
fi

# Новый API уже собран (в staging выше), схема готова, bootstrap выполнен —
# поднимаем его СРАЗУ, не дожидаясь публикации клиентской статики. npm ci + vite build
# клиента уже позади, но перенос dist-next копией — секунды.
systemctl restart tarnveil-api
RESTARTED=1

if [ "${TARNVEIL_DEPLOY_SERVER_ONLY:-0}" = 0 ]; then
cd "$APP/client"
# dist-next собран в staging. Переносим его в живой каталог копией (дистрибутив
# при этом не тронут), дальше прежний порядок: старые assets поверх (-n: новые не
# перетираем; держим 14 дней — вкладки со старым index.html не теряют ленивые
# страницы, см. lib/platform/staleBuild.ts), публикация установщиков, затем один
# mv dist-next в dist.
rm -rf dist-next
cp -a "$STAGING/client/dist-next" dist-next
if [ -d dist/assets ]; then
  cp -rpn dist/assets/. dist-next/assets/
  find dist-next/assets -type f -mtime +14 -delete
fi
rm -rf dist-prev
if [ -n "${TARNVEIL_RELEASE_VERSION:-}" ]; then
  bash "$APP/deploy/publish-release-files.sh" "$TARNVEIL_RELEASE_VERSION"
fi
[ -d dist ] && mv dist dist-prev
mv dist-next dist
rm -rf dist-prev
fi

# Страховка: если ранний рестарт выше когда-нибудь уберут, API всё равно поднимется.
if [ "$RESTARTED" = 0 ]; then
  systemctl restart tarnveil-api
fi

if [ "${TARNVEIL_DEPLOY_SERVER_ONLY:-0}" = 0 ]; then
id tarnmedia >/dev/null 2>&1 || { echo "tarnmedia user is missing; run deploy/setup.sh first" >&2; exit 1; }
test -f /etc/systemd/system/tarnmedia.service || { echo "tarnmedia.service is missing; run deploy/setup.sh first" >&2; exit 1; }
# Бинарник меняем rename'ом из того же каталога: install поверх живого файла
# даёт окно с обрезанной серединой, а rename ставит новый файл целиком и сразу;
# запущенный процесс до рестарта работает со старым inode.
chmod 0750 /usr/local/bin/.tarnmedia.new
chgrp tarnmedia /usr/local/bin/.tarnmedia.new
mv /usr/local/bin/.tarnmedia.new /usr/local/bin/tarnmedia
systemctl daemon-reload
systemctl restart tarnmedia
fi
systemctl is-active --quiet tarnveil-api
systemctl is-active --quiet tarnmedia

# Staging и предыдущий node_modules больше не нужны: сервисы поднялись.
rm -rf "$STAGING" "$APP/server/node_modules.prev"
REMOTE

echo "== [5/6] Смоук-тест =="
sleep 4

HEALTH=$(curl -fsS "$SITE/health" || true)
echo "$HEALTH" | grep -q '"status":"ok"' || fail "/health не ok: $HEALTH"
echo "-- /health: ok"

SFU_HEALTH=$(curl -fsS "$SITE/media-sfu/health" || true)
echo "$SFU_HEALTH" | grep -q '"service":"tarnmedia"' || fail "/media-sfu/health не ok: $SFU_HEALTH"
echo "-- TarnMedia: public /media-sfu/health ok"

ASSET=$(curl -fsS "$SITE/" | grep -o '/assets/index-[^"]*\.js' | head -1)
[ -n "$ASSET" ] || fail "в index.html не найден основной бандл (клиент не собрался?)"
ACODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE$ASSET")
[ "$ACODE" = 200 ] || fail "бандл $ASSET отдаёт $ACODE (index.html ссылается на несуществующий файл?)"
echo "-- статика: index.html -> $ASSET (200)"

# SEO-страницы должны присутствовать именно в публичной production-сборке. Локальный
# vite build этого не доказывает: git archive мог не включить незакоммиченный файл,
# а сервер — продолжить раздавать старый dist.
for SEO_PAGE in \
  '/about.html' \
  '/manifest.html' \
  '/web-messenger.html' \
  '/communities.html' \
  '/voice-and-video.html' \
  '/en/about.html' \
  '/en/manifest.html' \
  '/en/web-messenger.html' \
  '/en/communities.html' \
  '/en/voice-and-video.html' \
  '/keyboard-noise-demo.html' \
  '/en/remove-keyboard-noise.html' \
  '/check-audio.html' \
  '/product/voice-room.webp' \
  '/product/discussion.webp' \
  '/for-gamers.html' \
  '/for-streamers.html' \
  '/for-study.html' \
  '/for-teams.html' \
  '/privacy.html' \
  '/en/privacy.html' \
  '/metrika.js' \
  '/sitemap.xml'; do
  SEO_CODE=$(curl -fsS -o /dev/null -w '%{http_code}' "$SITE$SEO_PAGE" || true)
  [ "$SEO_CODE" = 200 ] || fail "SEO page $SEO_PAGE returned $SEO_CODE, expected 200"
  echo "-- SEO: $SEO_PAGE (200)"
done

SITEMAP=$(curl -fsS "$SITE/sitemap.xml" || true)
for SEO_URL in \
  "$SITE/" \
  "$SITE/about.html" \
  "$SITE/manifest.html" \
  "$SITE/web-messenger.html" \
  "$SITE/communities.html" \
  "$SITE/voice-and-video.html" \
  "$SITE/en/about.html" \
  "$SITE/en/manifest.html" \
  "$SITE/en/web-messenger.html" \
  "$SITE/en/communities.html" \
  "$SITE/en/voice-and-video.html" \
  "$SITE/keyboard-noise-demo.html" \
  "$SITE/en/remove-keyboard-noise.html" \
  "$SITE/check-audio.html" \
  "$SITE/for-gamers.html" \
  "$SITE/for-streamers.html" \
  "$SITE/for-study.html" \
  "$SITE/for-teams.html"; do
  echo "$SITEMAP" | grep -Fq "<loc>$SEO_URL</loc>" || fail "sitemap.xml не содержит $SEO_URL"
done
# Политика конфиденциальности — не точка входа: она помечена noindex и поэтому
# не должна попадать в sitemap. Иначе поисковик получает противоречивые сигналы
# и продолжает показывать её раньше страницы входа.
for NOINDEX_URL in "$SITE/privacy.html" "$SITE/en/privacy.html"; do
  if echo "$SITEMAP" | grep -Fq "<loc>$NOINDEX_URL</loc>"; then
    fail "sitemap.xml не должен содержать $NOINDEX_URL (страница помечена noindex)"
  fi
  NOINDEX_HTML=$(curl -fsS "$NOINDEX_URL" || true)
  grep -Eq '<meta name="robots" content="noindex' <<<"$NOINDEX_HTML" || fail "на $NOINDEX_URL нет robots noindex"
done
echo "-- SEO: sitemap содержит все индексируемые страницы, политика закрыта noindex и из sitemap убрана"

for METRIKA_PAGE in \
  '/about.html' \
  '/manifest.html' \
  '/web-messenger.html' \
  '/communities.html' \
  '/voice-and-video.html' \
  '/en/about.html' \
  '/en/manifest.html' \
  '/en/web-messenger.html' \
  '/en/communities.html' \
  '/en/voice-and-video.html' \
  '/keyboard-noise-demo.html' \
  '/en/remove-keyboard-noise.html' \
  '/check-audio.html' \
  '/for-gamers.html' \
  '/for-streamers.html' \
  '/for-study.html' \
  '/for-teams.html' \
  '/privacy.html' \
  '/en/privacy.html'; do
  METRIKA_HTML=$(curl -fsS "$SITE$METRIKA_PAGE" || true)
  # Страница, собранная vite как отдельный вход (check-audio.html), получает
  # относительные пути — сгенерированный бандл там "/metrika.js", а статика
  # из public/ сохраняет "/metrika.js". Проверяем оба вида.
  grep -Eq 'src="(/|\./)metrika\.js"' <<<"$METRIKA_HTML" || fail "на $METRIKA_PAGE не подключена Метрика"
done
echo "-- Метрика: подключена на всех 17 публичных HTML-страницах"

# DeepFilterNet загружается уже после входа в звонок, поэтому успешная сборка
# клиента сама по себе не доказывает, что сильный фильтр не уйдёт в fallback.
# Оба ассета закреплены по SHA-256: wasm исполняется в браузере, модель гоняет ONNX —
# подмена или битая копия на сервере не должна проходить молча (как у SmartNet).
for DFN_PIN in \
  "/dfn3/v3/pkg/df_bg.wasm 440b5d12b6ea7d95008736f844221d7874ee15de5cb10d3015002470fdba0432" \
  "/dfn3/v3/models/DeepFilterNet3_onnx.tar.gz c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616"; do
  DFN_ASSET=${DFN_PIN% *}
  DFN_SHA=${DFN_PIN#* }
  DFN_CODE=$(curl -fsSI -o /dev/null -w '%{http_code}' "$SITE$DFN_ASSET" || true)
  [ "$DFN_CODE" = 200 ] || fail "DeepFilter asset $DFN_ASSET returned $DFN_CODE, expected 200"
  DFN_PUBLIC_SHA=$(curl -fsS "$SITE$DFN_ASSET" | sha256sum | cut -d' ' -f1)
  [ "$DFN_PUBLIC_SHA" = "$DFN_SHA" ] || fail "DeepFilter $DFN_ASSET не совпадает с закреплённым SHA-256"
  echo "-- DeepFilter: $DFN_ASSET (200, SHA256 совпадает)"
done

for ORT_ASSET in \
  '/gtcrn/ort/ort-wasm-simd-threaded.mjs' \
  '/gtcrn/ort/ort-wasm-simd-threaded.wasm'; do
  ORT_CODE=$(curl -fsSI -o /dev/null -w '%{http_code}' "$SITE$ORT_ASSET" || true)
  [ "$ORT_CODE" = 200 ] || fail "onnxruntime asset $ORT_ASSET returned $ORT_CODE, expected 200"
  echo "-- onnxruntime: $ORT_ASSET (200)"
done

for SMARTNET_ASSET in "$SMARTNET_MODEL.onnx" "$SMARTNET_VAD_MODEL.onnx"; do
  EXPECTED_SHA=$(sha256sum "$SMARTNET_ASSETS/$SMARTNET_ASSET" | cut -d' ' -f1)
  PUBLIC_SHA=$(curl -fsS "$SITE/smartnet/$SMARTNET_ASSET" | sha256sum | cut -d' ' -f1)
  [ "$PUBLIC_SHA" = "$EXPECTED_SHA" ] || fail "публичная SmartNet-модель $SMARTNET_ASSET не совпадает с релизом"
  echo "-- SmartNet: $SMARTNET_ASSET SHA256 совпадает"
done

MECODE=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/auth/me")
[ "$MECODE" = 401 ] || fail "/auth/me без токена должен отдавать 401, получили $MECODE"
echo "-- API: /auth/me без токена -> 401 (роуты живы)"

echo "== [6/6] Стабильность процессов (нет рестарт-лупа) =="
R1=$(ssh -i "$SSH_KEY" "$HOST" "systemctl show tarnveil-api -p NRestarts --value")
sleep 5
R2=$(ssh -i "$SSH_KEY" "$HOST" "systemctl show tarnveil-api -p NRestarts --value")
[ "$R1" = "$R2" ] || fail "NRestarts растёт ($R1 -> $R2) — процесс падает и перезапускается"
echo "-- tarnveil-api: NRestarts=$R1, стабилен"
ssh -i "$SSH_KEY" "$HOST" "systemctl is-active --quiet tarnmedia" || fail "tarnmedia не active после деплоя"
echo "-- tarnmedia: active"
echo "-- последние строки журнала API (глазами, должно быть пусто):"
ssh -i "$SSH_KEY" "$HOST" "journalctl -u tarnveil-api -n 5 --no-pager" | tail -6

echo "== ГОТОВО: коммит $COMMIT задеплоен и проверен =="

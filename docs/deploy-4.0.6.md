# Деплой 4.0.6: чек-лист

Версия: **4.0.6** (коммит релиза — `chore(release): подготовить 4.0.6`).
Прод: `root@195.209.208.54`, `/opt/voxgrid`, сайт `https://tarnveil.ru`.

Выполнять из **Git Bash**, не из PowerShell: `deploy/deploy.sh` использует
`git archive | ssh`.

## 0. Подготовка на рабочей машине

```bash
cd /d/RuDiscord_test
git log -1 --oneline                 # ожидается chore(release): подготовить 4.0.6
git status --short                   # незакоммиченные файлы в HEAD не попадут
```

Тяжёлые артефакты и временные файлы держать на `D:`:

```bash
export TMPDIR=/d/RuDiscord_test/.tmp/deploy-tmp
mkdir -p "$TMPDIR"
```

## 1. Preflight на сервере (только чтение)

```bash
ssh -i ~/.ssh/rudiscord_deploy root@195.209.208.54 '
  df -h /opt /var &&
  pm2 status &&
  systemctl is-active tarnmedia &&
  cd /opt/voxgrid/server &&
  npx prisma migrate status &&
  grep -E "^(NODE_ENV|DM_ENC_KEY|CORS_ALLOWED_ORIGINS|CORS_ALLOW_NULL_ORIGIN)=" .env | sed "s/=.*/=<set>/" &&
  grep -E "^(TARNMEDIA_SIMULCAST|TARNMEDIA_UDP_PORT|TARNMEDIA_UDP_MIN|TARNMEDIA_UDP_MAX)=" /etc/tarnmedia.env
'
```

Проверить:

- `prisma migrate status` — только «have not yet been applied» для шести миграций
  4.0.6, без failed/drift.
- `NODE_ENV=production` (иначе localhost останется разрешён CORS-политикой).
- `DM_ENC_KEY` задан — иначе обычная личка хранится без at-rest шифрования.
- `TARNMEDIA_SIMULCAST` не задан или `on`; `TARNMEDIA_UDP_PORT` по умолчанию
  `42000` входит в открытый диапазон UDP 42000–42100.
- `current_user` базы — владелец БД: `CREATE EXTENSION pg_trgm` не требует
  superuser, но требует права владельца.

Сохранить текущий бинарник SFU для отката:

```bash
ssh -i ~/.ssh/rudiscord_deploy root@195.209.208.54 \
  'cp -p /usr/local/bin/tarnmedia /usr/local/bin/tarnmedia.pre-4.0.6 && ls -l /usr/local/bin/tarnmedia.pre-4.0.6'
```

## 2. Backup БД и uploads

`deploy.sh` сам делает `pm2 stop → backup.sh → prisma migrate deploy`, но свежий
бэкап нужен до любых изменений:

```bash
ssh -i ~/.ssh/rudiscord_deploy root@195.209.208.54 'bash /opt/voxgrid/deploy/backup.sh'
bash deploy/backup-pull.sh          # копия в /d/TarnVeil_backups
```

Проверить, что `db.dump.*` не пустой и `files.*.tar.gz` содержит `uploads/`.
Восстановление: `sudo -u postgres pg_restore -d tarnveil --clean --if-exists <dump>`.

## 3. Деплой

```bash
cd /d/RuDiscord_test
export TMPDIR=/d/RuDiscord_test/.tmp/deploy-tmp
SERVER_TESTS_ALREADY_PASSED=1 bash deploy/deploy.sh --dirty-ok
```

`--dirty-ok` нужен только потому, что в рабочей копии остаются чужие
незакоммиченные файлы (`.tmp`, marketing, github-pages): деплоится HEAD, они не
попадают на сервер. Полный server-тест уже прогнан локально на PostgreSQL 16;
флаг `SERVER_TESTS_ALREADY_PASSED=1` не отключает клиентские и Go-тесты.

Порядок внутри скрипта:

1. typecheck сервера и клиента, i18n, client `npm test`, `go test ./...`;
2. кросс-сборка TarnMedia `linux/amd64`;
3. `git archive` HEAD → `/opt/voxgrid/.staging`, сборка сервера и клиента там же;
   живой каталог синхронизируется только после успешных сборок, удаление орфанов;
4. атомарные свапы собранного: `dist/index.js` и `node_modules` сервера — rename'ами,
   бинарник TarnMedia — rename'ом из того же каталога;
5. при неприменённых миграциях: `pm2 stop voxgrid` → `backup.sh` (с проверкой места и
   `pg_restore --list`) → `prisma migrate deploy` → `prisma generate`; `trap` на сбой
   возвращает pm2, чтобы прод не остался остановленным;
6. `systemctl restart tarnveil-api` **сразу** после миграций и bootstrap — новый API
   поднимается до публикации клиентской статики (клиент уже собран в staging);
7. перенос `dist-next` из staging, перенос старых assets, публикация установщиков
   (только при `RELEASE_ARTIFACTS_VERSION`), атомарная замена `dist`;
8. установка бинарника и `systemctl restart tarnmedia`;
9. смоук-тест (включая закреплённые SHA-256 у SmartNet и DFN3-ассетов) и проверка
   отсутствия рестарт-лупа.

Установщики 4.0.6 опубликованы в GitHub Releases; legacy-site на `tarnveil.ru/download/`
по решению от 22.11.2026 не выкладывается — клиенты 4.0.2+ обновляются с GitHub
(`releases/latest`), более старые не поддерживаются.

Порядок рестарта: **API (`pm2 restart voxgrid`) → SFU (`systemctl restart
tarnmedia`)**. Протокол simulcast аддитивный: старый SFU и новый API совместимы
на время между шагами 7 и 8.

## 4. Health-check после деплоя

```bash
curl -fsS https://tarnveil.ru/health
curl -fsS https://tarnveil.ru/media-sfu/health
curl -s -o /dev/null -w '%{http_code}\n' https://tarnveil.ru/auth/me   # 401
ssh -i ~/.ssh/rudiscord_deploy root@195.209.208.54 '
  pm2 jlist | grep -o "\"restart_time\":[0-9]*" | head -1 &&
  systemctl is-active tarnmedia &&
  curl -fsS http://127.0.0.1:8089/metrics | grep -E "tarnmedia_(simulcast|remb|twcc|bwe)" | head -20 &&
  tail -20 /var/log/tarnmedia.log 2>/dev/null || journalctl -u tarnmedia -n 20 --no-pager
'
```

Ожидаемо: `{"status":"ok"}`, `"service":"tarnmedia"`, `401`, `active`,
`restart_time` не растёт при повторной проверке через 5–10 с, в логах нет
`panic`, `listen UDP mux`, `migrate` ошибок.

## 5. Смоук в браузере

- вход и обмен сообщениями в обычном чате;
- секретный чат: создание ключа, показ и сохранение кода, отправка, счётчик
  непрочитанного, отсутствие превью ссылок;
- восстановление секретного ключа кодом во втором браузерном профиле: история
  расшифровывается, старый код на сервере не хранится;
- экран участников сообщества и «Показать ещё» в админ-панели;
- карточка ссылки на закрытый сайт (например, Reddit) — домен без картинки;
- звонок на 3 участников, камера и демонстрация экрана, выход/возврат.

## 6. Полевой тест simulcast (два физических устройства)

1. Телефон в мобильной сети и ноутбук в Wi-Fi, одна комната. Публикатор —
   телефон, подписчик — ноутбук.
2. Зафиксировать у подписчика `tarnmedia_simulcast_layer{layer="f"}` и
   неизменный SSRC (`chrome://webrtc-internals`).
3. Авиарежим на телефоне 5–10 с, затем выключить: SFU делает ICE restart,
   подписчик возвращается без нового `participantId`, `packetsLost` растёт,
   затем слой поднимается `q/h → f`.
4. Переключить публикатора Wi-Fi → мобильная сеть. В течение 60 с после
   восстановления `tarnmedia_simulcast_switches_total` не растёт, слой не
   скачет вниз-вверх.
5. Записать `simulcast_layer`, `switches_total`, `packetsLost`, `bwe_target_bps`
   и ICE-путь. Проверить Safari, Firefox и Android WebView, если есть устройства.

## 7. Откат

- **Только simulcast:** `TARNMEDIA_SIMULCAST=off` в `/etc/tarnmedia.env` →
  `systemctl restart tarnmedia`. Клиент увидит `publish: false` и пойдёт старым
  путём без пересборки.
- **Код API + веб:** `DEPLOY_REF=<предыдущий-коммит> bash deploy/deploy.sh
  --dirty-ok`; для API без клиента — `SERVER_ONLY_DEPLOY=1`.
- **SFU:** вернуть сохранённый бинарник:
  `install -o root -g tarnmedia -m 0750 /usr/local/bin/tarnmedia.pre-4.0.6
  /usr/local/bin/tarnmedia && systemctl restart tarnmedia`.
- **БД:** миграции аддитивные, откат кода без отката схемы безопасен. Полное
  восстановление — только при порче данных: остановить pm2, `pg_restore` из
  свежего дампа, затем `pm2 start voxgrid`.
- **Важно:** старый сервер не фильтрует `DirectMessage.thread`. Если после
  выката уже созданы секретные сообщения, откат кода смешает обычный и секретный
  потоки в одном списке. В этом случае откат допустим только вместе с
  восстановлением БД либо после решения продукта.

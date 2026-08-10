#!/usr/bin/env bash
# Бэкап TarnVeil: БД (PostgreSQL) + загруженные файлы. Кладёт в $APP/backups — отдельно
# от рабочих данных, переживает случайный rm/плохую миграцию (но НЕ падение самого
# диска/VPS, для этого бэкапы забирает на ПК deploy/backup-pull.sh).
# Запуск по расписанию: crontab -e на сервере →
#   0 4 * * * bash /opt/voxgrid/deploy/backup.sh
set -euo pipefail

APP=/opt/voxgrid
DB_NAME=tarnveil
BACKUP_DIR="$APP/backups"
KEEP_DAYS=14
TS=$(date +%Y%m%d_%H%M%S)

mkdir -p "$BACKUP_DIR"

# pg_dump -Fc — сжатый custom-формат, консистентный снимок живой базы (MVCC),
# сервер останавливать не надо. Восстановление:
#   sudo -u postgres pg_restore -d tarnveil --clean --if-exists <файл>
# Запускаем от postgres (peer-auth, без пароля в скрипте); редирект пишет файл от root.
sudo -u postgres pg_dump -Fc "$DB_NAME" > "$BACKUP_DIR/db.dump.$TS"
[ -s "$BACKUP_DIR/db.dump.$TS" ] || { echo "!! pg_dump дал пустой файл"; exit 1; }

# Аватарки/вложения — обычным tar (не переписываются построчно как БД, гонки не боимся).
# ⚠️ downloads/ (установщики и APK) СОЗНАТЕЛЬНО НЕ бэкапим: это пересобираемые артефакты
# сборки, они и так лежат на ПК в client/release. Раньше они сюда входили — 2.3 ГБ уже
# сжатых exe заново паковались КАЖДУЮ ночь, 24 копии заняли 37 ГБ на диске VPS (и ещё
# 28 ГБ на ПК через backup-pull.sh) при 10 МБ реальных пользовательских файлов внутри.
tar -czf "$BACKUP_DIR/files.$TS.tar.gz" -C "$APP/server" uploads

# Старше KEEP_DAYS дней — удаляем, чтобы диск не забился со временем.
# dev.db.* — дожитие бэкапов SQLite-эпохи (до катовера 2026-07-18), сами исчезнут через 14 дней.
find "$BACKUP_DIR" -maxdepth 1 \( -name 'db.dump.*' -o -name 'dev.db.*' \) -mtime +$KEEP_DAYS -delete
find "$BACKUP_DIR" -maxdepth 1 -name 'files.*.tar.gz' -mtime +$KEEP_DAYS -delete

echo "[$(date -Iseconds)] backup ok: db.dump.$TS ($(du -h "$BACKUP_DIR/db.dump.$TS" | cut -f1)), files.$TS.tar.gz ($(du -h "$BACKUP_DIR/files.$TS.tar.gz" | cut -f1))" >> "$BACKUP_DIR/backup.log"

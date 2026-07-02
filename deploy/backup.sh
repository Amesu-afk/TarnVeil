#!/usr/bin/env bash
# Бэкап TarnVeil: БД + загруженные файлы. Кладёт в $APP/backups — отдельно от рабочих
# данных, переживает случайный rm/плохую миграцию (но НЕ падение самого диска/VPS,
# для этого бэкапы нужно ещё и забирать с сервера отдельно).
# Запуск по расписанию: crontab -e на сервере →
#   0 4 * * * bash /opt/voxgrid/deploy/backup.sh
set -euo pipefail

APP=/opt/voxgrid
BACKUP_DIR="$APP/backups"
KEEP_DAYS=14
TS=$(date +%Y%m%d_%H%M%S)

mkdir -p "$BACKUP_DIR"

# sqlite3 .backup — консистентный снимок живой БД (безопасно под WAL, pm2 останавливать не надо).
sqlite3 "$APP/server/prisma/dev.db" ".backup '$BACKUP_DIR/dev.db.$TS'"

# Аватарки/вложения/APK — обычным tar (не переписываются построчно как БД, гонки не боимся).
tar -czf "$BACKUP_DIR/files.$TS.tar.gz" -C "$APP/server" uploads downloads

# Старше KEEP_DAYS дней — удаляем, чтобы диск не забился со временем.
find "$BACKUP_DIR" -maxdepth 1 -name 'dev.db.*' -mtime +$KEEP_DAYS -delete
find "$BACKUP_DIR" -maxdepth 1 -name 'files.*.tar.gz' -mtime +$KEEP_DAYS -delete

echo "[$(date -Iseconds)] backup ok: dev.db.$TS ($(du -h "$BACKUP_DIR/dev.db.$TS" | cut -f1)), files.$TS.tar.gz ($(du -h "$BACKUP_DIR/files.$TS.tar.gz" | cut -f1))" >> "$BACKUP_DIR/backup.log"

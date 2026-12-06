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

umask 077
mkdir -p "$BACKUP_DIR"
# Дамп пишет postgres (см. pg_dump ниже), поэтому каталог принадлежит ему и
# закрыт от всех остальных: 700 + umask 077 держат дамп и архив uploads
# недостижимыми для любого локального процесса с меньшими привилегиями.
chown postgres:postgres "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Место: падение pg_dump посреди записи оставляет частичный файл, а проверка
# «файл не пустой» его пропускает — и 14 дней он лежит как «валидный» бэкап.
# Требуем запас на текущий размер базы + uploads и 200 МБ сверху.
DB_BYTES=$(sudo -u postgres psql -tAc "SELECT pg_database_size('$DB_NAME')" 2>/dev/null || echo 0)
UPLOADS_KB=$(du -sk "$APP/server/uploads" 2>/dev/null | cut -f1 || echo 0)
FREE_KB=$(df -Pk "$BACKUP_DIR" | awk 'NR==2 {print $4}')
NEED_KB=$(( DB_BYTES / 1024 + UPLOADS_KB + 204800 ))
[ "$FREE_KB" -ge "$NEED_KB" ] || { echo "!! мало места под бэкап: свободно ${FREE_KB} КБ, нужно ~${NEED_KB} КБ"; exit 1; }

# pg_dump -Fc — сжатый custom-формат, консистентный снимок живой базы (MVCC),
# сервер останавливать не надо. Восстановление:
#   sudo -u postgres pg_restore -d tarnveil --clean --if-exists <файл>
# Запускаем от postgres (peer-auth, без пароля в скрипте); файл создаёт сам
# postgres с umask 077 — pg_restore --list ниже читает его тем же пользователем.
sudo -u postgres bash -c 'umask 077; exec pg_dump -Fc "$1" > "$2"' _ "$DB_NAME" "$BACKUP_DIR/db.dump.$TS"
[ -s "$BACKUP_DIR/db.dump.$TS" ] || { echo "!! pg_dump дал пустой файл"; rm -f "$BACKUP_DIR/db.dump.$TS"; exit 1; }
# Файл custom-формата обязан читаться pg_restore: обрезанный дамп так не пройдёт.
sudo -u postgres pg_restore --list "$BACKUP_DIR/db.dump.$TS" > /dev/null 2>&1 \
  || { echo "!! дамп не читается pg_restore — файл битый, удаляю"; rm -f "$BACKUP_DIR/db.dump.$TS"; exit 1; }

# Аватарки/вложения — обычным tar (не переписываются построчно как БД, гонки не боимся).
# ⚠️ downloads/ (установщики и APK) СОЗНАТЕЛЬНО НЕ бэкапим: это пересобираемые артефакты
# сборки, они и так лежат на ПК в client/release. Раньше они сюда входили — 2.3 ГБ уже
# сжатых exe заново паковались КАЖДУЮ ночь, 24 копии заняли 37 ГБ на диске VPS (и ещё
# 28 ГБ на ПК через backup-pull.sh) при 10 МБ реальных пользовательских файлов внутри.
tar -czf "$BACKUP_DIR/files.$TS.tar.gz" -C "$APP/server" uploads
tar -tzf "$BACKUP_DIR/files.$TS.tar.gz" > /dev/null 2>&1 \
  || { echo "!! архив uploads не читается — удаляю"; rm -f "$BACKUP_DIR/files.$TS.tar.gz"; exit 1; }

# Старше KEEP_DAYS дней — удаляем, чтобы диск не забился со временем.
# dev.db.* — дожитие бэкапов SQLite-эпохи (до катовера 2026-07-18), сами исчезнут через 14 дней.
find "$BACKUP_DIR" -maxdepth 1 \( -name 'db.dump.*' -o -name 'dev.db.*' \) -mtime +$KEEP_DAYS -delete
find "$BACKUP_DIR" -maxdepth 1 -name 'files.*.tar.gz' -mtime +$KEEP_DAYS -delete

# Лог не должен расти вечно: оставляем последние 2000 записей.
if [ -f "$BACKUP_DIR/backup.log" ]; then
  tail -n 2000 "$BACKUP_DIR/backup.log" > "$BACKUP_DIR/backup.log.tmp" && mv "$BACKUP_DIR/backup.log.tmp" "$BACKUP_DIR/backup.log"
fi
echo "[$(date -Iseconds)] backup ok: db.dump.$TS ($(du -h "$BACKUP_DIR/db.dump.$TS" | cut -f1)), files.$TS.tar.gz ($(du -h "$BACKUP_DIR/files.$TS.tar.gz" | cut -f1))" >> "$BACKUP_DIR/backup.log"

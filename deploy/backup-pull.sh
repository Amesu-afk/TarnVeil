#!/usr/bin/env bash
# Забирает свежий бэкап с VPS на этот ПК — вторая копия за пределами сервера
# (серверные бэкапы из backup.sh лежат на том же диске, что и живая БД, и умрут
# вместе с VPS; эта копия закрывает и этот сценарий).
# Запускается планировщиком Windows ежедневно (задача «TarnVeil backup pull») или руками:
#   bash deploy/backup-pull.sh
set -euo pipefail

SSH_KEY=~/.ssh/rudiscord_deploy
HOST=root@195.209.208.54
REMOTE_DIR=/opt/voxgrid/backups
DEST=/d/TarnVeil_backups
KEEP_DAYS=30

mkdir -p "$DEST"

# Самые свежие бэкапы на сервере (БД + архив uploads/downloads)
LATEST_DB=$(ssh -i "$SSH_KEY" "$HOST" "ls -t $REMOTE_DIR/db.dump.* 2>/dev/null | head -1")
LATEST_FILES=$(ssh -i "$SSH_KEY" "$HOST" "ls -t $REMOTE_DIR/files.*.tar.gz 2>/dev/null | head -1")
[ -n "$LATEST_DB" ] || { echo "!! на сервере нет бэкапов БД — проверь cron backup.sh"; exit 1; }

for f in $LATEST_DB $LATEST_FILES; do
  base=$(basename "$f")
  if [ -s "$DEST/$base" ]; then
    echo "-- уже есть: $base"
  else
    scp -i "$SSH_KEY" "$HOST:$f" "$DEST/$base"
    [ -s "$DEST/$base" ] || { echo "!! скачался пустой $base"; exit 1; }
    echo "-- скачан: $base"
  fi
done

# Локальные копии старше KEEP_DAYS дней — чистим (dev.db.* — SQLite-эпоха до 2026-07-18)
find "$DEST" -maxdepth 1 \( -name 'db.dump.*' -o -name 'dev.db.*' -o -name 'files.*.tar.gz' \) -mtime +$KEEP_DAYS -delete

# Лог не должен расти вечно: оставляем последние 2000 записей.
if [ -f "$DEST/pull.log" ]; then
  tail -n 2000 "$DEST/pull.log" > "$DEST/pull.log.tmp" && mv "$DEST/pull.log.tmp" "$DEST/pull.log"
fi
echo "[$(date -Iseconds)] pull ok: $(basename "$LATEST_DB") + $(basename "${LATEST_FILES:-—}")" >> "$DEST/pull.log"

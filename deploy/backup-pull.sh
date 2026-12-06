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

umask 077
mkdir -p "$DEST"
chmod 700 "$DEST"

# Самые свежие бэкапы на сервере (БД + архив uploads/downloads)
LATEST_DB=$(ssh -i "$SSH_KEY" "$HOST" "ls -t $REMOTE_DIR/db.dump.* 2>/dev/null | head -1")
LATEST_FILES=$(ssh -i "$SSH_KEY" "$HOST" "ls -t $REMOTE_DIR/files.*.tar.gz 2>/dev/null | head -1")
[ -n "$LATEST_DB" ] || { echo "!! на сервере нет бэкапов БД — проверь cron backup.sh"; exit 1; }

for f in $LATEST_DB $LATEST_FILES; do
  base=$(basename "$f")
  # Сверяем по хэшу, а не по непустоте: частично скачанная старая копия иначе
  # считалась бы валидной вечно, а битая новая — успешной.
  remote_sha=$(ssh -i "$SSH_KEY" "$HOST" "sha256sum '$f'" | cut -d' ' -f1)
  [ -n "$remote_sha" ] || { echo "!! не удалось получить хэш $base с сервера"; exit 1; }
  if [ -s "$DEST/$base" ] && [ "$(sha256sum "$DEST/$base" | cut -d' ' -f1)" = "$remote_sha" ]; then
    echo "-- уже есть и сверен по хэшу: $base"
    continue
  fi
  scp -i "$SSH_KEY" "$HOST:$f" "$DEST/$base"
  [ -s "$DEST/$base" ] || { echo "!! скачался пустой $base"; exit 1; }
  [ "$(sha256sum "$DEST/$base" | cut -d' ' -f1)" = "$remote_sha" ] || { echo "!! хэш $base не совпал с серверным — копия битая, удаляю"; rm -f "$DEST/$base"; exit 1; }
  echo "-- скачан и сверен: $base"
done

# Локальные копии старше KEEP_DAYS дней — чистим (dev.db.* — SQLite-эпоха до 2026-07-18)
find "$DEST" -maxdepth 1 \( -name 'db.dump.*' -o -name 'dev.db.*' -o -name 'files.*.tar.gz' \) -mtime +$KEEP_DAYS -delete

# Лог не должен расти вечно: оставляем последние 2000 записей.
if [ -f "$DEST/pull.log" ]; then
  tail -n 2000 "$DEST/pull.log" > "$DEST/pull.log.tmp" && mv "$DEST/pull.log.tmp" "$DEST/pull.log"
fi
echo "[$(date -Iseconds)] pull ok: $(basename "$LATEST_DB") + $(basename "${LATEST_FILES:-—}")" >> "$DEST/pull.log"

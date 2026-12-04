#!/bin/sh
# Sauvegarde automatique de la base (service « backups » de compose.prod.yaml).
# Chaque jour à BACKUP_TIME (UTC) : pg_dump, contrôle de lisibilité (pg_restore --list), rotation.
# Au démarrage, une sauvegarde est faite tout de suite si la dernière date de plus de 24 h.
# Échec : alerte sur ALERT_WEBHOOK_URL. Réussite : signal sur BACKUP_HEARTBEAT_URL (surveillance externe).
set -u
TIME="${BACKUP_TIME:-02:30}"
KEEP="${BACKUP_KEEP_DAYS:-30}"
DIR=/backups

clean() { head -c 300 "$1" | tr -d '"\\' | tr '\n\t' '  '; }
log() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $*"; }

alert() {
  [ -n "${ALERT_WEBHOOK_URL:-}" ] || return 0
  text="**Sauvegarde DVC en échec**\n\n$1"
  wget -q -T 10 -O /dev/null --header 'Content-Type: application/json' \
    --post-data "{\"text\":\"$text\",\"subject\":\"Sauvegarde DVC en échec\",\"body\":\"$1\"}" "$ALERT_WEBHOOK_URL" \
    || log "alerte webhook impossible"
}

backup() {
  name="dvc-$(date -u +%Y%m%d-%H%M%S).dump"
  if ! pg_dump -Fc -f "$DIR/$name.partial" 2>/tmp/err; then
    log "ÉCHEC pg_dump : $(cat /tmp/err)"; rm -f "$DIR/$name.partial"; alert "pg_dump : $(clean /tmp/err)"; return 1
  fi
  if ! pg_restore --list "$DIR/$name.partial" >/dev/null 2>/tmp/err; then
    log "ÉCHEC contrôle : $(cat /tmp/err)"; rm -f "$DIR/$name.partial"; alert "fichier illisible : $(clean /tmp/err)"; return 1
  fi
  mv "$DIR/$name.partial" "$DIR/$name"
  log "sauvegarde $name ($(du -h "$DIR/$name" | cut -f1))"
  find "$DIR" -maxdepth 1 -name 'dvc-*.dump' -mtime +"$KEEP" -print -delete | sed 's/^/supprimée (rotation) : /'
  [ -z "${BACKUP_HEARTBEAT_URL:-}" ] || wget -q -T 10 -O /dev/null "$BACKUP_HEARTBEAT_URL" || log "signal de vie impossible"
}

mkdir -p "$DIR"
log "sauvegarde automatique : chaque jour à $TIME UTC, conservation $KEEP jours, dossier $DIR"
if [ -z "$(find "$DIR" -maxdepth 1 -name 'dvc-*.dump' -mmin -1440)" ]; then backup; fi
last=""
while true; do
  today=$(date -u +%Y-%m-%d)
  if [ "$(date -u +%H:%M)" = "$TIME" ] && [ "$last" != "$today" ]; then
    last="$today"
    backup
  fi
  sleep 20
done

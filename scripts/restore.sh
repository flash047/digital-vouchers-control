#!/usr/bin/env bash
# Restaure une sauvegarde : REMPLACE toutes les données actuelles.
#   ./scripts/restore.sh backups/dvc-20261204-023000.dump
set -euo pipefail
cd "$(dirname "$0")/.."
file="${1:?Usage : ./scripts/restore.sh <fichier.dump>}"
[ -f "$file" ] || { echo "Fichier introuvable : $file" >&2; exit 1; }
compose() { if grep -q "^COMPOSE_FILE=" .env; then docker compose "$@"; else docker compose -f compose.yaml -f compose.prod.yaml "$@"; fi; }
read -r -p "Toutes les données actuelles seront remplacées par $file. Tapez RESTAURER pour confirmer : " answer
[ "$answer" = "RESTAURER" ] || { echo "Restauration annulée."; exit 1; }
compose stop proxy 2>/dev/null || true
compose stop web api worker backups
compose cp "$file" db:/tmp/restore.dump
compose exec -T db pg_restore -U dvc -d dvc --clean --if-exists --no-owner --single-transaction /tmp/restore.dump
compose exec -T db rm -f /tmp/restore.dump
compose up -d --wait
echo "Restauration terminée."

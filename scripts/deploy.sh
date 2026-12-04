#!/usr/bin/env bash
# Mise à jour sur le serveur de production.
#   ./scripts/deploy.sh            dernière version de main
#   ./scripts/deploy.sh <commit>   version précise (retour arrière : le commit noté au déploiement précédent)
# Étapes : sauvegarde de la base, récupération du code, reconstruction (lint + tests), démarrage, contrôle.
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { if grep -q "^COMPOSE_FILE=" .env; then docker compose "$@"; else docker compose -f compose.yaml -f compose.prod.yaml "$@"; fi; }
[ -f .env ] || { echo "Fichier .env manquant (modèle : .env.example)." >&2; exit 1; }

previous=$(git rev-parse --short HEAD)
if [ -n "$(compose ps -q db 2>/dev/null)" ]; then
  echo "== Sauvegarde avant mise à jour"
  ./scripts/backup.sh
fi

echo "== Récupération du code"
git fetch --quiet origin
git checkout --quiet "${1:-main}"
[ -n "${1:-}" ] || git pull --quiet --ff-only origin main
current=$(git rev-parse --short HEAD)

echo "== Construction et démarrage ($previous -> $current)"
compose up -d --build --wait

echo "== Contrôle"
compose exec -T web wget -q -O - http://127.0.0.1:8080/api/health && echo
compose ps --format 'table {{.Service}}\t{{.Status}}'
echo "$(date -u '+%Y-%m-%d %H:%M:%S') $previous -> $current" >> deploy/deploiements.log
echo "Déployé : $current. Retour arrière : ./scripts/deploy.sh $previous"

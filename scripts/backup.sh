#!/usr/bin/env bash
# Sauvegarde immédiate de la base (en plus de la sauvegarde automatique quotidienne).
set -euo pipefail
cd "$(dirname "$0")/.."
compose() { if grep -q "^COMPOSE_FILE=" .env; then docker compose "$@"; else docker compose -f compose.yaml -f compose.prod.yaml "$@"; fi; }
compose --profile backup run --rm backup

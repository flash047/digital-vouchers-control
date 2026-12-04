#!/usr/bin/env bash
# Vérifie qu'une sauvegarde se restaure vraiment, dans une base jetable (la production n'est pas touchée).
#   ./scripts/test-restauration.sh                 dernière sauvegarde du dossier backups/ (ou BACKUP_DIR)
#   ./scripts/test-restauration.sh <fichier.dump>
# À faire au moins une fois par mois, et à noter dans le registre d'exploitation.
set -euo pipefail
cd "$(dirname "$0")/.."
dir="${BACKUP_DIR:-$(grep -E '^BACKUP_DIR=' .env 2>/dev/null | cut -d= -f2- || true)}"
dir="${dir:-backups}"
file="${1:-$(ls -1t "$dir"/dvc-*.dump 2>/dev/null | head -1)}"
[ -n "$file" ] && [ -f "$file" ] || { echo "Aucune sauvegarde trouvée dans $dir." >&2; exit 1; }
name="dvc-test-restauration-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
echo "== Sauvegarde testée : $file ($(du -h "$file" | cut -f1))"
docker run -d --name "$name" -e POSTGRES_PASSWORD=test -e POSTGRES_USER=dvc -e POSTGRES_DB=dvc postgres:16-alpine >/dev/null
for _ in $(seq 1 60); do docker exec "$name" pg_isready -U dvc -d dvc -q 2>/dev/null && break; sleep 1; done
sleep 2
docker cp "$file" "$name:/tmp/test.dump"
docker exec "$name" pg_restore -U dvc -d dvc --no-owner --exit-on-error /tmp/test.dump
echo "== Contenu restauré"
docker exec "$name" psql -U dvc -d dvc -At -F ' : ' -c "
  SELECT 'magasins', count(*)::text FROM \"Store\" UNION ALL
  SELECT 'comptes', count(*)::text FROM \"User\" UNION ALL
  SELECT 'vérifications', count(*)::text FROM \"Verification\" UNION ALL
  SELECT 'bons brûlés', count(*)::text FROM \"Redemption\" UNION ALL
  SELECT 'bons suivis', count(*)::text FROM \"TrackedVoucher\" UNION ALL
  SELECT 'anomalies', count(*)::text FROM \"Anomaly\" UNION ALL
  SELECT 'journal', count(*)::text FROM \"AuditLog\" UNION ALL
  SELECT 'dernière vérification', coalesce(max(at)::text, '-') FROM \"Verification\";"
echo "== Restauration réussie"

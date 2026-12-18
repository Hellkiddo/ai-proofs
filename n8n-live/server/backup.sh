#!/usr/bin/env bash
# Daily n8n backup. Run by cron (see SETUP.md). Keeps the last 14 days in ~/n8n-backups.
#
# What it saves:
#   workflows-DATE.json     every workflow, readable JSON (easy to re-import)
#   credentials-DATE.json   credentials, still encrypted with N8N_ENCRYPTION_KEY
#   n8n-data-DATE.tgz       the whole n8n data folder (database, settings)
# n8n is stopped for a few seconds while the data folder is copied, so the database copy is whole.
# Keep a copy of .env (it holds N8N_ENCRYPTION_KEY) outside this server too.
set -euo pipefail

cd "$(dirname "$0")"
OUT="$HOME/n8n-backups"
DAY="$(date +%F)"
mkdir -p "$OUT"
chmod 700 "$OUT"

# 1. Readable exports while n8n runs.
docker compose exec -T n8n n8n export:workflow --all --output=/tmp/workflows.json >/dev/null
docker compose exec -T n8n n8n export:credentials --all --output=/tmp/credentials.json >/dev/null
docker compose cp n8n:/tmp/workflows.json "$OUT/workflows-$DAY.json"
docker compose cp n8n:/tmp/credentials.json "$OUT/credentials-$DAY.json"
docker compose exec -T n8n rm -f /tmp/workflows.json /tmp/credentials.json

# 2. Whole data folder, with n8n stopped for a moment.
CID="$(docker compose ps -aq n8n)"
docker compose stop n8n >/dev/null
# --volumes-from mounts the stopped n8n container's data folder at the same path.
docker run --rm --volumes-from "$CID":ro -v "$OUT":/backup alpine \
  tar czf "/backup/n8n-data-$DAY.tgz" -C /home/node/.n8n . || { docker compose start n8n; exit 1; }
docker compose start n8n >/dev/null

chmod 600 "$OUT"/*-"$DAY".*

# 3. Remove backups older than 14 days.
find "$OUT" -maxdepth 1 -type f \( -name 'workflows-*.json' -o -name 'credentials-*.json' -o -name 'n8n-data-*.tgz' \) -mtime +14 -delete

echo "$(date '+%F %T') backup ok: $OUT/*-$DAY.*"

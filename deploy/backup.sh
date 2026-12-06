#!/usr/bin/env bash
# Cópia do banco: para o app por alguns segundos (cópia consistente do PGlite), compacta e religa.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
stamp=$(date +%Y%m%d-%H%M)
docker compose stop app >/dev/null
tar -czf "backups/cfo-$stamp.tar.gz" -C data cfo
docker compose start app >/dev/null
chmod 600 "backups/cfo-$stamp.tar.gz"
ls -1t backups/cfo-*.tar.gz | tail -n +15 | xargs -r rm --
echo "$(date -Is) backup cfo-$stamp.tar.gz"

#!/usr/bin/env bash
# Usado pelo workflow Sync. Lê cfo.enc do branch cfo-data, sincroniza e grava de volta.
#
# O branch guarda um único commit (sem histórico), para o repositório não crescer a cada sync.
# A gravação só vale se o branch ainda estiver onde estava quando lemos (--force-with-lease); se o
# app gravou uma edição no meio, lemos de novo e refazemos o sync em cima dela.
set -euo pipefail
BRANCH=cfo-data
FILE="$RUNNER_TEMP/cfo.enc"
git config user.name "cfo-sync"
git config user.email "cfo-sync@users.noreply.github.com"

for attempt in 1 2 3; do
  rm -f "$FILE"
  if git fetch --quiet --depth=1 origin "$BRANCH" 2>/dev/null; then
    lease=$(git rev-parse FETCH_HEAD)
    git show "$lease:cfo.enc" > "$FILE"
  else
    lease=""
  fi
  status=0
  npx tsx scripts/vault.ts sync "$FILE" || status=$?
  # 2 = algum banco falhou, mas o resto foi gravado no cofre.
  if [ "$status" -ne 0 ] && [ "$status" -ne 2 ]; then exit "$status"; fi
  blob=$(git hash-object -w "$FILE")
  tree=$(printf '100644 blob %s\tcfo.enc\n' "$blob" | git mktree)
  commit=$(git commit-tree "$tree" -m "Sync $(date -u +%Y-%m-%dT%H:%MZ)")
  if git push --quiet --force-with-lease="refs/heads/$BRANCH:$lease" origin "$commit:refs/heads/$BRANCH"; then
    echo "Cofre gravado."
    exit "$status"
  fi
  echo "O branch mudou durante o sync (edição pelo app). Tentando de novo ($attempt)."
  sleep 5
done
echo "Não foi possível gravar depois de 3 tentativas."
exit 1

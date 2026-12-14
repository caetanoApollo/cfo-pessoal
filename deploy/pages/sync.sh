#!/usr/bin/env bash
# Usado pelo workflow Sync. Lê cfo.enc do branch cfo-data, sincroniza e grava de volta.
#
# O branch guarda um único commit (sem histórico do git), para o repositório não crescer a cada
# sync. Dentro dele ficam o cfo.enc atual e history/AAAA-MM-DD.enc: a primeira versão gravada em
# cada dia, dos últimos 30 dias, que o app pode restaurar.
#
# A gravação só vale se o branch ainda estiver onde estava quando lemos (--force-with-lease); se o
# app gravou uma edição no meio, lemos de novo e refazemos o sync em cima dela.
#
# Repositório privado para os dados: com a variável CFO_DATA_REPO (dono/nome) e o secret
# CFO_DATA_TOKEN, o cofre é lido e gravado lá. Na primeira vez, se lá ainda não houver cofre, o
# conteúdo do branch cfo-data deste repositório é levado junto (cofre e histórico).
set -euo pipefail
BRANCH=cfo-data
FILE="$RUNNER_TEMP/cfo.enc"
KEEP_DAYS=30
# Resumo sem criptografia para o widget do iPhone (o que vai nele: src/widget/summary.ts).
export SUMMARY_FILE="$RUNNER_TEMP/resumo.json"
SUMMARY_BRANCH=cfo-resumo
git config user.name "cfo-sync"
git config user.email "cfo-sync@users.noreply.github.com"

if [ -n "${CFO_DATA_REPO:-}" ]; then
  if [ -z "${CFO_DATA_TOKEN:-}" ]; then
    echo "::error::A variável CFO_DATA_REPO está definida, mas falta o secret CFO_DATA_TOKEN."
    exit 1
  fi
  REMOTE="${SYNC_DATA_REMOTE:-https://x-access-token:${CFO_DATA_TOKEN}@github.com/${CFO_DATA_REPO}.git}"
  echo "Cofre no repositório de dados separado."
else
  REMOTE=origin
fi

TODAY=$(TZ=America/Sao_Paulo date +%F)
OLDEST=$(TZ=America/Sao_Paulo date -d "$TODAY -$KEEP_DAYS days" +%F)

# Árvore nova: cfo.enc + history/, com a versão de hoje se ainda não houver, e sem as de mais de
# KEEP_DAYS dias. $1 = commit lido (ou vazio).
# Publica o resumo do widget num branch público deste repositório (sempre origin, mesmo com o cofre
# em outro repositório): um commit só, com resumo.json. Falha aqui não derruba o sync.
push_summary() {
  [ -s "$SUMMARY_FILE" ] || return 0
  local blob tree commit
  blob=$(git hash-object -w "$SUMMARY_FILE") || return 0
  tree=$(printf '100644 blob %s\tresumo.json\n' "$blob" | git mktree) || return 0
  commit=$(git commit-tree "$tree" -m "Resumo $(date -u +%Y-%m-%dT%H:%MZ)") || return 0
  if git push --quiet --force origin "$commit:refs/heads/$SUMMARY_BRANCH"; then
    echo "Resumo do widget publicado."
  else
    echo "Resumo do widget não publicado."
  fi
}

build_tree() {
  local base="$1" blob entries htree
  blob=$(git hash-object -w "$FILE")
  entries=""
  if [ -n "$base" ]; then
    entries=$(git ls-tree "$base:history" 2>/dev/null || true)
  fi
  if ! printf '%s\n' "$entries" | grep -q $'\t'"$TODAY.enc\$"; then
    entries=$(printf '%s\n100644 blob %s\t%s.enc' "$entries" "$blob" "$TODAY")
  fi
  # Nomes começam pela data; fica o que é de OLDEST em diante, no máximo 40 arquivos.
  entries=$(printf '%s\n' "$entries" | awk -F'\t' -v min="$OLDEST" 'NF == 2 && substr($2, 1, 10) >= min' | sort -t$'\t' -k2 | tail -n 40)
  htree=$(printf '%s\n' "$entries" | git mktree)
  printf '100644 blob %s\tcfo.enc\n040000 tree %s\thistory\n' "$blob" "$htree" | git mktree
}

for attempt in 1 2 3; do
  rm -f "$FILE" "$SUMMARY_FILE"
  lease=""
  base=""
  if git fetch --quiet --depth=1 "$REMOTE" "$BRANCH" 2>/dev/null; then
    lease=$(git rev-parse FETCH_HEAD)
    base="$lease"
    git show "$base:cfo.enc" > "$FILE"
  elif [ "$REMOTE" != origin ] && git fetch --quiet --depth=1 origin "$BRANCH" 2>/dev/null; then
    # Primeira vez no repositório de dados: leva o cofre e o histórico do branch deste repositório.
    base=$(git rev-parse FETCH_HEAD)
    git show "$base:cfo.enc" > "$FILE"
    echo "Levando o cofre deste repositório para o repositório de dados."
  fi
  status=0
  # SYNC_CMD e SYNC_DATA_REMOTE só existem para o teste deste script (test/sync-script.test.ts).
  ${SYNC_CMD:-npx tsx scripts/vault.ts sync} "$FILE" || status=$?
  # 2 = algum banco falhou, mas o resto foi gravado no cofre.
  if [ "$status" -ne 0 ] && [ "$status" -ne 2 ]; then exit "$status"; fi
  tree=$(build_tree "$base")
  commit=$(git commit-tree "$tree" -m "Sync $(date -u +%Y-%m-%dT%H:%MZ)")
  if git push --quiet --force-with-lease="refs/heads/$BRANCH:$lease" "$REMOTE" "$commit:refs/heads/$BRANCH"; then
    echo "Cofre gravado. Versões guardadas: $(git ls-tree "$tree:history" | wc -l)."
    push_summary || true
    exit "$status"
  fi
  echo "O branch mudou durante o sync (edição pelo app). Tentando de novo ($attempt)."
  sleep 5
done
echo "Não foi possível gravar depois de 3 tentativas."
exit 1

#!/usr/bin/env bash
# Envia um cofre criado no seu computador (npm run vault -- export cfo.enc) para o branch cfo-data,
# substituindo o que houver lá. Use uma vez, para levar o histórico, regras, nomes e metas que já
# estão no banco local. Rode na raiz do projeto:
#   bash deploy/pages/upload.sh cfo.enc https://github.com/SEU_USUARIO/REPOSITORIO_PUBLICO
# Sem a URL, envia para o remote origin.
set -euo pipefail
FILE="${1:?Uso: bash deploy/pages/upload.sh cfo.enc [URL do repositório público]}"
REMOTE="${2:-origin}"
BRANCH=cfo-data
blob=$(git hash-object -w "$FILE")
tree=$(printf '100644 blob %s\tcfo.enc\n' "$blob" | git mktree)
commit=$(git commit-tree "$tree" -m "Cofre enviado do computador")
git push --force "$REMOTE" "$commit:refs/heads/$BRANCH"
echo "Enviado. Apague o arquivo local se não for usar mais: rm $FILE"

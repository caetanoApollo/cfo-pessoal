#!/usr/bin/env bash
# Envia o código do commit atual para o main de um repositório público, num commit novo sem
# histórico privado. Só arquivos versionados vão (nada de .env, data/ ou decisoes.json).
# Uso: bash deploy/pages/publish-code.sh URL_DO_REPOSITORIO_PUBLICO
set -euo pipefail
URL="${1:?Uso: bash deploy/pages/publish-code.sh URL_DO_REPOSITORIO_PUBLICO}"
cd "$(git rev-parse --show-toplevel)"

# CPF (11 dígitos) ou CNPJ (14) que não sejam os exemplos usados nos testes.
ALLOWED='12345678909|98765432100|11144477735|52998224725|11222333000181|11444777000161|42591651000143|42591651000144'
found=$(git grep -nE '\b[0-9]{11}\b|\b[0-9]{14}\b' HEAD -- ':!package-lock.json' | grep -vE "$ALLOWED" || true)
if [ -n "$found" ]; then
  echo "Parece haver CPF ou CNPJ real nestes arquivos. Troque por exemplos antes de publicar:"
  echo "$found"
  exit 1
fi

tree=$(git rev-parse "HEAD^{tree}")
# O commit novo vai em cima do main público (se já existir): o histórico público só tem versões
# publicadas, nunca os commits do repositório privado, e o push não precisa de força.
parent=""
if git fetch --quiet --depth=1 "$URL" main 2>/dev/null; then parent="-p $(git rev-parse FETCH_HEAD)"; fi
commit=$(git commit-tree "$tree" $parent -m "CFO pessoal ($(git rev-parse --short HEAD))")
git push "$URL" "$commit:refs/heads/main"
echo "Código publicado. O workflow Pages publica o app em alguns minutos."

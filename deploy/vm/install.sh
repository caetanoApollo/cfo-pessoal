#!/usr/bin/env bash
# Instalação completa numa VM nova, com perguntas: prepara a VM, cria o .env, sobe o app com HTTPS
# e, se a VM tiver memória, o Ollama local com o modelo "cfo".
#
# Rode na VM, dentro da pasta do projeto:  sudo bash deploy/vm/install.sh
# Pode rodar de novo: se o .env já existir, ele pergunta antes de trocar.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "Rode com sudo."; exit 1; fi
cd "$(dirname "$0")/../.."
OWNER="${SUDO_USER:-ubuntu}"

bash deploy/vm/setup.sh

ask() { # ask VAR "pergunta" [padrão]
  local __v; read -r -p "$2${3:+ [$3]}: " __v; printf -v "$1" '%s' "${__v:-${3:-}}"
}
ask_secret() { # ask_secret VAR "pergunta"
  local __v; read -r -s -p "$2: " __v; echo; printf -v "$1" '%s' "$__v"
}

write_env=1
if [ -f .env ]; then
  ask redo "Já existe um .env. Refazer as perguntas e substituir? (s/N)" "n"
  [[ "$redo" =~ ^[sS] ]] || write_env=0
fi

if [ "$write_env" = 1 ]; then
  ip=$(curl -fsS -4 --max-time 5 https://ifconfig.me 2>/dev/null || true)
  echo
  echo "== Endereço"
  echo "   Precisa de um nome apontando para o IP desta VM${ip:+ ($ip)}."
  echo "   Grátis: crie algumacoisa.duckdns.org em duckdns.org e coloque esse IP."
  ask domain "Endereço (sem https://)"
  [ -n "$domain" ] || { echo "Endereço obrigatório."; exit 1; }

  echo
  echo "== Pluggy (as mesmas credenciais do .env do seu computador)"
  ask pluggy_id "PLUGGY_CLIENT_ID"
  ask_secret pluggy_secret "PLUGGY_CLIENT_SECRET (não aparece ao digitar)"
  ask pluggy_items "PLUGGY_ITEM_IDS (separados por vírgula; vazio se não souber)"

  echo
  echo "== Senha do app (mínimo 12 caracteres; uma frase funciona bem)"
  while :; do
    ask_secret pass "Senha"
    ask_secret pass2 "Repita"
    [ "$pass" = "$pass2" ] && [ "${#pass}" -ge 12 ] && break
    echo "   Senhas diferentes ou curtas demais. De novo."
  done

  echo
  echo "== Assistente de IA"
  mem_gb=$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)
  default_ai=cloud; [ "$mem_gb" -ge 12 ] && default_ai=local
  echo "   local: Ollama nesta VM, grátis, dados não saem (precisa de 12 GB ou mais; esta VM tem ${mem_gb} GB)"
  echo "   cloud: Ollama Cloud, precisa de chave e créditos em ollama.com"
  echo "   nao:   sem assistente por enquanto"
  ask ai_mode "Qual? (local/cloud/nao)" "$default_ai"
  ai_key=""
  if [ "$ai_mode" = cloud ]; then ask_secret ai_key "Chave do Ollama (ollama.com, Settings, Keys)"; fi

  umask 077
  {
    echo "CFO_DOMAIN=$domain"
    echo "PLUGGY_CLIENT_ID=$pluggy_id"
    echo "PLUGGY_CLIENT_SECRET=$pluggy_secret"
    echo "PLUGGY_ITEM_IDS=$pluggy_items"
    echo "CFO_PASSWORD_HASH="
    echo "CFO_SESSION_SECRET="
    case "$ai_mode" in
      local) echo "COMPOSE_PROFILES=ollama"; echo "AI_BASE_URL=http://ollama:11434/v1"; echo "AI_MODEL=cfo"; echo "AI_API_KEY=" ;;
      cloud) echo "AI_API_KEY=$ai_key" ;;
    esac
  } > .env
  chown "$OWNER" .env
  chmod 600 .env
fi

echo
echo "== Construindo o app (alguns minutos na primeira vez)"
docker compose build app

if [ "$write_env" = 1 ]; then
  # A senha vai pela entrada padrão, nunca pela linha de comando (que aparece em ps).
  out=$(printf '%s\n' "$pass" | docker compose run --rm -T --no-deps app npx tsx scripts/password.ts)
  hash=$(printf '%s\n' "$out" | sed -n 's/^CFO_PASSWORD_HASH=//p')
  secret=$(printf '%s\n' "$out" | sed -n 's/^CFO_SESSION_SECRET=//p')
  [ -n "$hash" ] && [ -n "$secret" ] || { echo "Falha ao gerar o hash da senha."; exit 1; }
  sed -i "s|^CFO_PASSWORD_HASH=.*|CFO_PASSWORD_HASH=$hash|; s|^CFO_SESSION_SECRET=.*|CFO_SESSION_SECRET=$secret|" .env
  unset pass pass2
fi

echo
echo "== Subindo"
docker compose up -d

if grep -q '^COMPOSE_PROFILES=.*ollama' .env; then
  echo
  echo "== Ollama local: baixando o modelo (alguns GB, pode levar vários minutos)"
  for i in $(seq 1 30); do docker compose exec -T ollama ollama list >/dev/null 2>&1 && break; sleep 2; done
  base=$(sed -n 's/^FROM //p' deploy/ollama/Modelfile)
  docker compose exec -T ollama ollama pull "$base"
  docker compose exec -T ollama ollama create cfo -f /modelfiles/Modelfile
  docker compose restart app
fi

domain=$(sed -n 's/^CFO_DOMAIN=//p' .env)
echo
echo "Pronto. Abra https://$domain"
echo "Se não abrir em 2 minutos: confira as portas 80 e 443 na Security List da Oracle e"
echo "veja os registros com:  docker compose logs -f caddy app"

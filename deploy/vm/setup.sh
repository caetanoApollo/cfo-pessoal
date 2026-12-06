#!/usr/bin/env bash
# Prepara uma VM Ubuntu (Azure, Google Cloud, AWS, Oracle ou outra) para o CFO pessoal.
# Rode na VM, dentro da pasta do projeto:  sudo bash deploy/vm/setup.sh
# Idempotente: pode rodar de novo sem estragar nada.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then echo "Rode com sudo."; exit 1; fi
cd "$(dirname "$0")/../.."

echo "== Docker"
if ! command -v docker >/dev/null; then
  apt-get update -y
  apt-get install -y ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
usermod -aG docker "${SUDO_USER:-ubuntu}" || true

echo "== Firewall da própria VM"
# Só as imagens da Oracle vêm com iptables bloqueando tudo menos a 22. Nas outras nuvens o
# firewall fica no painel (Azure: Network Security Group; Google: regras de firewall da VPC).
if iptables -S INPUT 2>/dev/null | grep -q -- "-j REJECT"; then
for port in 80 443; do
  if ! iptables -C INPUT -p tcp --dport "$port" -m state --state NEW -j ACCEPT 2>/dev/null; then
    iptables -I INPUT 5 -p tcp --dport "$port" -m state --state NEW -j ACCEPT
  fi
done
if ! iptables -C INPUT -p udp --dport 443 -j ACCEPT 2>/dev/null; then iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT; fi
if command -v netfilter-persistent >/dev/null; then netfilter-persistent save; else DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent && netfilter-persistent save; fi
else
  echo "   nada a fazer aqui; libere 80 e 443 no painel da nuvem"
fi

echo "== Swap de 2 GB (o build do front precisa de memória nas VMs pequenas)"
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== Pasta do banco (o container roda como o usuário node, uid 1000)"
mkdir -p data/cfo
chown -R 1000:1000 data/cfo
chmod 700 data/cfo

echo "== Atualizações de segurança automáticas"
apt-get install -y unattended-upgrades >/dev/null && dpkg-reconfigure -f noninteractive unattended-upgrades || true

echo "== Backup diário às 4h (guarda 14 dias em ./backups)"
cron_line="0 4 * * * cd $(pwd) && bash deploy/backup.sh >> backups/backup.log 2>&1"
mkdir -p backups && chown "${SUDO_USER:-ubuntu}" backups
( crontab -l 2>/dev/null | grep -v 'deploy/backup.sh'; echo "$cron_line" ) | crontab -

echo
echo "Pronto. Próximos passos:"
echo "  1. Libere as portas 80 e 443 no painel da nuvem (veja deploy/README.md)."
echo "  2. Crie o .env:  cp deploy/.env.server.example .env  e preencha."
echo "  3. Suba:        docker compose up -d --build"

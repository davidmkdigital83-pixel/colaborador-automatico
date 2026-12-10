#!/usr/bin/env bash
# Instalador da Evolution API (WhatsApp não oficial) para o Colaborador Automático.
# Feito para servidor grátis da Oracle Cloud (Ubuntu 22.04/24.04, ARM ou AMD), mas serve em qualquer VPS Ubuntu.
# Uso (no terminal do servidor):
#   curl -fsSL https://raw.githubusercontent.com/davidmkdigital83-pixel/colaborador-automatico/main/evolution/instalar.sh | sudo bash
set -euo pipefail

DIR=/opt/evolution
echo "==> Colaborador Automático — instalando a Evolution API em $DIR"

# 1) Docker
if ! command -v docker >/dev/null 2>&1; then
  echo "==> Instalando Docker..."
  apt-get update -y
  apt-get install -y ca-certificates curl
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

# 2) Liberar portas 80 e 443 no firewall interno (as imagens Ubuntu da Oracle bloqueiam por padrão)
if command -v iptables >/dev/null 2>&1; then
  for p in 80 443; do
    iptables -C INPUT -p tcp --dport $p -j ACCEPT 2>/dev/null || iptables -I INPUT 5 -p tcp -m state --state NEW --dport $p -j ACCEPT
  done
  if command -v netfilter-persistent >/dev/null 2>&1; then netfilter-persistent save || true; fi
fi
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q active; then ufw allow 80/tcp; ufw allow 443/tcp; fi

# 3) Endereço público com HTTPS grátis (sslip.io aponta o nome para o IP do servidor)
IP=$(curl -fsS https://api.ipify.org || curl -fsS https://ifconfig.me)
DOMINIO="${DOMINIO:-$(echo "$IP" | tr . -).sslip.io}"
mkdir -p "$DIR"; cd "$DIR"

# 4) Chaves (geradas uma vez e mantidas em reinstalações)
if [ ! -f .env ]; then
  KEY=$(openssl rand -hex 24)
  PGPASS=$(openssl rand -hex 16)
  cat > .env <<EOF
SERVER_URL=https://$DOMINIO
AUTHENTICATION_API_KEY=$KEY
POSTGRES_PASSWORD=$PGPASS
DATABASE_ENABLED=true
DATABASE_PROVIDER=postgresql
DATABASE_CONNECTION_URI=postgresql://evolution:$PGPASS@postgres:5432/evolution?schema=public
DATABASE_CONNECTION_CLIENT_NAME=colaborador_automatico
DATABASE_SAVE_DATA_INSTANCE=true
DATABASE_SAVE_DATA_NEW_MESSAGE=false
DATABASE_SAVE_MESSAGE_UPDATE=false
DATABASE_SAVE_DATA_CONTACTS=true
DATABASE_SAVE_DATA_CHATS=true
CACHE_REDIS_ENABLED=true
CACHE_REDIS_URI=redis://redis:6379/6
CACHE_REDIS_PREFIX_KEY=evolution
CACHE_LOCAL_ENABLED=false
CONFIG_SESSION_PHONE_CLIENT=Colaborador Automatico
CONFIG_SESSION_PHONE_NAME=Chrome
QRCODE_LIMIT=30
DEL_INSTANCE=false
LANGUAGE=pt-BR
EOF
  chmod 600 .env
fi

cat > Caddyfile <<EOF
$DOMINIO {
  reverse_proxy evolution:8080
}
EOF

cat > docker-compose.yml <<'EOF'
services:
  evolution:
    image: evoapicloud/evolution-api:latest
    restart: always
    env_file: .env
    volumes: ["evolution_instances:/evolution/instances"]
    depends_on: [postgres, redis]
  postgres:
    image: postgres:16-alpine
    restart: always
    environment:
      POSTGRES_USER: evolution
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: evolution
    volumes: ["pg_data:/var/lib/postgresql/data"]
  redis:
    image: redis:7-alpine
    restart: always
    command: redis-server --appendonly yes
    volumes: ["redis_data:/data"]
  caddy:
    image: caddy:2-alpine
    restart: always
    ports: ["80:80", "443:443"]
    volumes: ["./Caddyfile:/etc/caddy/Caddyfile", "caddy_data:/data"]
    depends_on: [evolution]
volumes:
  evolution_instances:
  pg_data:
  redis_data:
  caddy_data:
EOF

# 5) Se a imagem oficial não existir para este processador (ARM), compila a partir do código-fonte
if ! docker pull evoapicloud/evolution-api:latest >/dev/null 2>&1; then
  echo "==> Imagem pronta indisponível para $(uname -m); compilando do código-fonte (leva alguns minutos)..."
  apt-get install -y git
  rm -rf /tmp/evolution-src && git clone --depth 1 https://github.com/EvolutionAPI/evolution-api.git /tmp/evolution-src
  docker build -t evoapicloud/evolution-api:latest /tmp/evolution-src
fi

docker compose --env-file .env up -d

echo "==> Aguardando a API responder..."
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "https://$DOMINIO" 2>/dev/null || curl -fsS -o /dev/null -H "Host: $DOMINIO" http://127.0.0.1 2>/dev/null; then break; fi
  sleep 5
done

KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | cut -d= -f2)
echo
echo "================================================================"
echo " PRONTO! Cole estes dois dados no Colaborador Automático:"
echo " Integrações → Evolution API"
echo
echo "   URL da Evolution:   https://$DOMINIO"
echo "   Chave (API key):    $KEY"
echo
echo " Depois: Salvar chaves → Testar conexões."
echo " Para ver de novo:  sudo cat $DIR/.env | grep AUTHENTICATION"
echo "================================================================"

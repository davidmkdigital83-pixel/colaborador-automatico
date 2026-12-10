# Evolution API — servidor do WhatsApp não oficial

O Colaborador Automático conversa com o WhatsApp por meio da Evolution API (código aberto).
Ela precisa ficar ligada 24h, por isso roda num servidor separado (Railway ou VPS).

## Opção A — Railway (recomendado, sem terminal)
1. railway.com → New Project → Deploy a Template → "Evolution API" (com Postgres e Redis).
2. Em Variables do serviço Evolution, confira AUTHENTICATION_API_KEY (gerada pelo template).
3. Em Settings → Networking → Generate Domain (porta 8080).
4. No Colaborador Automático → Integrações → Evolution API: cole o domínio (https://...) e a AUTHENTICATION_API_KEY.

## Opção B — VPS com Docker
    cp .env.example .env   # edite SERVER_URL, AUTHENTICATION_API_KEY e senhas
    docker compose up -d
Coloque um proxy com HTTPS (Caddy/Nginx) na frente da porta 8080.

## Depois de ligar
No painel: Minhas Contas → Conectar WhatsApp → leia o QR Code com o número que vai atender.
Use um número dedicado: conexão não oficial pode ser bloqueada se disparar demais.

# Evolution API — servidor do WhatsApp não oficial

O Colaborador Automático conversa com o WhatsApp por meio da Evolution API (código aberto).
Ela precisa ficar ligada 24h, por isso roda num servidor separado (Railway ou VPS).

## Opção 0 — Oracle Cloud grátis (um comando)
1. Crie a conta em oracle.com/cloud/free e uma instância Ubuntu (Ampere A1, 2 OCPU / 12 GB, ou a AMD Micro).
2. Em Networking → VCN → Security List, adicione regras de entrada TCP 80 e 443 (origem 0.0.0.0/0).
3. No terminal da instância (Cloud Shell ou SSH), rode:

       curl -fsSL https://raw.githubusercontent.com/davidmkdigital83-pixel/colaborador-automatico/main/evolution/instalar.sh | sudo bash

4. O script instala Docker, Postgres, Redis, Evolution e HTTPS grátis (sslip.io) e mostra no fim a URL e a chave.

## Opção A — Railway (sem terminal, pago)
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

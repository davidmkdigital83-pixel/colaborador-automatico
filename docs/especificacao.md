# Colaborador Automático — especificação resumida

Documento completo (editável): https://claude.ai/artifact/G78aQM2dU5cttUwGcR6h99

## Produto
Plataforma SaaS em que criadores e empresários montam bots que vendem planos e packs no Telegram e no WhatsApp, recebem por Pix e entregam o acesso automaticamente.

## Modelos de cobrança
- **Gateway D10:** 5% (roteiro) ou 10% (IA) por venda, mínimo R$ 1,49; saque R$ 1,00.
- **Gateway próprio:** R$ 0,50 por venda; o dinheiro cai direto na conta do cliente (split). Modelo recomendado.
- Cartão de crédito opcional: 10% (mín. R$ 1,99), libera 1x por semana.

## Telas (menu)
- **Painel:** Dashboard, Carteira
- **Vendas:** Pedidos, Assinantes, Planos, Packs, Meus chatters
- **Operação:** Agentes (assistente de 5 etapas), Minhas Contas, Canais & Grupos
- **Marketing:** Publicações (mídia/enquete/texto, recorrência, auto-apagar), Galeria, Mailing, Rastreio, Afiliados, Indicações (Bronze 15% → Diamante 30%)
- **Automação:** Fluxos (roteiro: abertura, lembrete com desconto crescente, order bump em cascata, recuperação 15–120 min, pós-venda; IA: amostras grátis, persona, 4 tons, 3 objetivos, follow-up, produtos permitidos, teto de desconto e estilo de negociação, base de conhecimento, regras de segurança), Conversas, Integrações (Meta, TikTok, Google, UTMify, webhook), API, MCP, Relatórios
- **Conta:** Minha conta

## Arquitetura
Painel (este repositório, Vercel) → Supabase (Auth, Postgres com RLS, Storage) ← Motor dos bots (Fase 1: webhooks Telegram/WhatsApp, fila de jobs, IA) → Gateway Pix com split.

## Roadmap
1. **Fase 1:** bot do Telegram por token, fluxo Roteiro, Pix com split, entrega por link de convite, expiração e renovação.
2. **Fase 2:** modo IA real, Conversas ao vivo, relatórios com dados reais.
3. **Fase 3:** rastreio + pixels pelo servidor, mailing, publicações.
4. **Fase 4:** afiliados, indicações, API pública e webhooks.
5. **Fase 5:** WhatsApp (Cloud API) e servidor MCP.

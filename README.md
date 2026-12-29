# Colaborador Automático

Plataforma da D10 Companny para criar agentes de vendas no Telegram e no WhatsApp: fluxos de venda (roteiro ou IA), planos e packs, Pix, entrega automática do acesso, relatórios, mailing, rastreio, afiliados e indicações.

## Onde está cada coisa

| Caminho | O que é |
| --- | --- |
| `index.html` | O painel inteiro (telas, lógica, simulador de conversa) |
| `vendor/` | Biblioteca do Supabase (cópia local, sem depender de CDN) |
| `supabase/migrations/` | Esquema do banco, na ordem em que foi aplicado |
| `docs/especificacao.md` | Mapa de módulos, arquitetura e roadmap |
| `vercel.json` | Configuração de publicação na Vercel |

## Serviços

- **Supabase:** projeto `colaborador-automatico` (`ovpajpdifewkyiwzdyct`, região São Paulo). Login por e-mail e senha, tabela `workspaces` com o estado de cada conta, 11 tabelas espelho (agents, products, orders, leads…) com RLS por usuário e bucket `galeria` no Storage.
- **Vercel:** projeto `colaborador-automatico`, site estático (sem build).

A chave usada no `index.html` é a chave **publicável** do Supabase. Ela pode ficar no navegador: o que protege os dados são as políticas RLS.

## O que já funciona

- Cadastro, login, "esqueci minha senha" e sair
- Todas as telas, salvando na nuvem: cada usuário vê só os próprios dados
- Galeria com upload para o Supabase Storage
- Simulador de conversa (roteiro e IA) com Pix simulado
- CRM (`#crm`): leads por etapa, ficha com conversa, pedidos, etiquetas e anotações. Tem também tarefas com lembrete e relatório de conversão. Precisa das migrações `20261229200000_crm.sql` e `20261229210000_crm_tarefas_relatorio.sql`; o lembrete sai pelo cron `crm-lembretes` (a cada minuto) para o WhatsApp do próprio dono, se a extensão estiver online. Mover um lead à mão não muda o funil da IA; "Pagamento" e "Comprou" vêm só do pedido real

## Motor dos bots (`supabase/functions/motor`)

Uma Edge Function com rotas:

| Rota | Função |
| --- | --- |
| `/motor/telegram?bot=<id>` | Webhook do Telegram (assinado com segredo por bot) |
| `/motor/whatsapp?bot=<id>&s=<segredo>` | Webhook da Evolution API (WhatsApp não oficial) |
| `/motor/mp-webhook?ws=<id>` | Notificação do Mercado Pago (o pagamento é sempre reconsultado na API) |
| `/motor/admin` | Ações do painel (exige login): conectar bot, QR do WhatsApp, testar chaves, responder conversa |
| `/motor/tick` | Fila a cada minuto (pg_cron): lembretes, recuperação de Pix, posts, mailing, vencimentos, win-back |

Fluxo de venda: /start → abertura (mídia + botões) → escolha do produto → order bump em cascata → Pix (Mercado Pago) → pagamento aprovado → link de convite único do canal (ou arquivos do pack) → pós-venda. Modo IA usa a OpenAI com o "cérebro" do agente.

Para publicar o motor depois de mudar o código: `npx esbuild supabase/functions/motor/index.ts --bundle --format=esm --platform=neutral --external:jsr:* --outfile=motor.js` e implante `motor.js` como função `motor` (verify_jwt desligado).

## O que falta

- Servidor da Evolution API para o WhatsApp não oficial
- Pixels (Meta CAPI etc.) disparados pelo motor
- E-mail de confirmação real: hoje o cadastro confirma automaticamente (`auto_confirm_email`). Antes de vender, configure em Supabase → Authentication → URL Configuration o endereço do site, ligue a confirmação de e-mail e remova esse gatilho.

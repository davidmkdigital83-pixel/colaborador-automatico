# BarberPro — Gestão para Barbearias

Sistema próprio de gestão para barbearias: agenda online, gestão de
clientes, serviços, profissionais, financeiro, fidelidade, pacotes,
estoque e avaliações — tudo em um só lugar.

> Projeto independente, inspirado em funcionalidades genéricas de agenda
> para barbearias. Não copia marca, código ou textos de nenhum outro
> aplicativo.

## Stack

- **Next.js 14** (App Router) + **React 18** + **TypeScript**
- **Tailwind CSS** (tema escuro próprio)
- **Supabase** (Postgres + Auth + RLS) via `@supabase/ssr` e
  `@supabase/supabase-js`
- **lucide-react** (ícones)
- Pagamento via **Mercado Pago** (padrão BR) ou **Asaas** — só `fetch`,
  sem SDK novo
- WhatsApp via **Cloud API oficial** (padrão), **Evolution API** ou
  **Z-API** — só `fetch`
- E-mail transacional via **Resend** ou **SMTP**

## Como rodar

```bash
npm install
npm run dev
```

Abra [http://localhost:3000](http://localhost:3000).

Sem Supabase configurado (ou com `NEXT_PUBLIC_DEMO_MODE=true`), o app
roda em **modo demo**: dados de exemplo da barbearia fictícia
"Navalha & Cia — Irecê/BA" salvos no navegador (localStorage). Tudo o
que você cria ou edita no painel fica salvo neste navegador. Se fizer o
onboarding no modo demo, a sua barbearia substitui a de exemplo.

## Onde os dados ficam

- **Painel** (`src/lib/store.ts`): cada tela usa
  `useCollection('services' | 'clients' | 'appointments' | ...)` e
  `useDoc('settings')`. No modo demo grava no localStorage; com Supabase
  grava na tabela `records` (uma linha por item, dados em `jsonb`),
  isolada por barbearia pelo RLS. Só o que mudou é enviado.
- **Páginas públicas** (`src/lib/public-client.ts`): busca, página da
  barbearia, agendamento e "Meus agendamentos" passam pelas rotas
  `/api/public/*`, que rodam no servidor com a service role e devolvem
  só o que pode ser público (sem comissão, sem dados de outros clientes).
- **Integrações entre módulos**: concluir um atendimento na Agenda lança
  a receita no Financeiro (e conta ponto de fidelidade e comissão);
  fechar uma comanda lança a receita e dá baixa no estoque dos produtos;
  vender um pacote lança a receita; agendamento pago online (webhook)
  marca o horário como pago e lança a receita.
- **Agendamento online**: os horários livres respeitam o horário de
  funcionamento (Configurações), o expediente de cada profissional e a
  duração dos serviços já marcados; o servidor confere de novo na hora
  de gravar, para dois clientes não pegarem o mesmo horário.

## Módulos implementados

- **Landing** (`/`) — funcionalidades, preços e planos (Solo, Equipe,
  Pro) com botão de assinatura ligado ao checkout real
- **Onboarding** (`/onboarding`) — cadastro da barbearia em 4 passos:
  Localização → Segmentação → Serviços → Profissionais. O passo
  Serviços tem Descrição\*, Valor, Duração, botão "Adicionar +" e a
  tabela "Serviços Cadastrados". No fim, cria a conta do dono no
  Supabase Auth e o establishment (com claim `establishment_id`)
- **Login** (`/login`) — abas Sou cliente / Sou dono, login real via
  Supabase Auth, cadastro de cliente, "Esqueci minha senha"
  (`/auth/reset`), nova senha (`/auth/update-password`) e callback de
  confirmação (`/auth/callback`)
- **Painel do gestor** (`/painel`, protegido por middleware):
  dashboard, Agenda (dia/semana, encaixe, lista de espera), Serviços
  (valor, tempo, categoria, cor), Profissionais (comissão, serviços,
  permissões, horários), Clientes, Financeiro (pagar/receber, fluxo
  diário/mensal/por profissional), Comissões e vales, Estoque (mín/máx,
  alerta de baixo), Comandas, Pacotes, Produtos, Fidelidade (1 ponto
  por atendimento), Promoções/WhatsApp, Aniversariantes, Mensagens de
  retorno, Relatórios, Avaliações + impressão de comprovante,
  Configurações
- **Portal do cliente** — busca por nome/cidade (`/buscar`), página do
  estabelecimento com abas Serviços/Profissionais/Fidelidade/Produtos/
  Pacotes/Avaliações (`/estabelecimento/[slug]`), fluxo de agendamento
  serviço → dia → profissional → horário (`/agendar`) e Meus
  Agendamentos (`/meus-agendamentos`)
- **APIs públicas** — `GET /api/public/establishments`,
  `GET /api/public/establishment`, `GET /api/public/slots`,
  `POST /api/public/book`, `GET|POST /api/public/me` (cancelar e avaliar)
- **APIs** — `POST /api/onboarding`, `POST /api/whatsapp/reminder`,
  `GET /api/whatsapp/status`,
  `POST /api/email/appointment-confirmation`,
  `POST /api/payments/checkout`, `GET /api/payments/checkout`,
  `POST /api/payments/webhook`

## Como ligar o Supabase

1. Crie um projeto em [https://supabase.com](https://supabase.com).
2. No **SQL Editor**, rode as migrations em ordem:
   `supabase/migrations/0001_init.sql` (tabelas base),
   `0002_payment_transactions.sql` (transações de pagamento do webhook)
   e `0003_records_and_rls_fix.sql` (tabela `records`, onde o painel
   grava, e correção do RLS — a 0001 lia o `establishment_id` no lugar
   errado do JWT e bloqueava tudo).
   - Alternativa via CLI: `supabase link` + `supabase db push`.
3. Copie **URL** e **anon key** em *Settings → API*, e a
   **service_role key** (secret, só no servidor).
4. Crie o `.env.local` (use `.env.example` como base):

   ```bash
   cp .env.example .env.local
   ```

   Preencha `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` e
   ponha `NEXT_PUBLIC_DEMO_MODE=false`.

### Supabase Auth — como funciona

- **Cadastro do dono**: no fim do onboarding, `signUp` cria o usuário
  com `role: 'owner'`; `POST /api/onboarding` cria o establishment e
  grava `app_metadata: { role: 'owner', establishment_id }` via Admin
  API (service role). Todo `app_metadata` vai automaticamente para o
  JWT, e o RLS lê o claim
  `(auth.jwt() -> 'app_metadata' ->> 'establishment_id')`.
  `user_metadata` nunca é fonte de autorização.
- **Confirmação de e-mail e recuperação de senha**: nativas do
  Supabase Auth (Authentication → Providers → Email). Se a confirmação
  estiver ligada, o dono recém-cadastrado vai para
  `/login?message=conta_criada` e só entra após confirmar o e-mail.
  Configure o **Site URL** e os **Redirect URLs** no Supabase para
  apontar para o domínio do app, incluindo
  `<APP_URL>/auth/callback`.
- **Rotas protegidas**: `src/middleware.ts` protege `/painel/*` e
  `/meus-agendamentos` (valida o token e renova a sessão; sem sessão,
  redireciona para `/login?next=...`). Em modo demo ou sem Supabase,
  deixa passar.
- **Cliente**: entra com Supabase Auth; o agendamento e "Meus
  agendamentos" mandam o token para o servidor. O cadastro do cliente na
  barbearia é criado no primeiro agendamento (e casado pelo e-mail só se
  ele estiver confirmado).
- **Onboarding sem sessão**: com a confirmação de e-mail ligada, a rota
  `/api/onboarding` aceita concluir sem sessão apenas para conta criada
  há menos de 1 hora e ainda não confirmada. Dono que já entrou e não tem
  barbearia é levado ao onboarding e a barbearia é ligada à conta dele.
- **Rotas de envio** (`/api/whatsapp/reminder`,
  `/api/email/appointment-confirmation`, `/api/payments/checkout`):
  com Supabase, exigem o dono logado.

## Como ligar o WhatsApp

Em `.env.local`, escolha o provedor com `WHATSAPP_PROVIDER`:

- **Cloud API oficial (padrão)**: crie o app em Meta for Developers
  → WhatsApp → API Setup; preencha `WHATSAPP_ACCESS_TOKEN`,
  `WHATSAPP_PHONE_NUMBER_ID` e `WHATSAPP_API_VERSION` (padrão `v21.0`).
- **Evolution API**: `WHATSAPP_PROVIDER=evolution` +
  `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`.
- **Z-API**: `WHATSAPP_PROVIDER=zapi` + `ZAPI_INSTANCE_ID`,
  `ZAPI_TOKEN`, `ZAPI_CLIENT_TOKEN`.

Código em `src/lib/whatsapp.ts`: `sendWhatsAppMessage`,
`sendAppointmentReminder`, `sendAppointmentConfirmation`,
`sendReturnMessage`, `sendBirthdayMessage`, `isWhatsAppConfigured()`.
Telefones BR são normalizados para E.164 e os logs mascaram o número
(só os últimos 4 dígitos). Sem configuração, as funções retornam
`{sent:false, reason:'not_configured'}` e o painel usa links `wa.me`
como fallback. Nada é enviado de verdade sem credenciais válidas.

## Como ligar o e-mail transacional

Confirmação de cadastro e recuperação de senha são do Supabase Auth
(acima). Para confirmação de agendamento, configure em `.env.local`:

- **Resend**: `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM`.
- **SMTP**: `EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`,
  `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`.

Código em `src/lib/email.ts` (`sendAppointmentConfirmationEmail`,
`sendWelcomeEmail`, `isEmailConfigured()`). Sem configuração, loga e
retorna `{sent:false, reason:'not_configured'}`.

## Como ligar o pagamento online

Em `.env.local`, escolha o provedor com `PAYMENTS_PROVIDER`:

- **Mercado Pago (padrão BR)**: `MERCADOPAGO_ACCESS_TOKEN`,
  `MERCADOPAGO_PUBLIC_KEY`, `MERCADOPAGO_WEBHOOK_SECRET`.
  Cadastre o webhook no painel do Mercado Pago apontando para
  `<APP_URL>/api/payments/webhook`.
- **Asaas**: `PAYMENTS_PROVIDER=asaas`, `ASAAS_API_KEY`,
  `ASAAS_ENV=sandbox|production`, `ASAAS_WEBHOOK_TOKEN`. Cadastre o
  webhook no Asaas para o mesmo endereço.

Código em `src/lib/payments.ts`: `createPlanCheckout`,
`createAppointmentPayment` (Pix + cartão via checkout hospedado),
`getPaymentStatus`, `verifyWebhookSignature`,
`normalizeWebhookEvent`, catálogo `PLANS` (Solo, Equipe, Pro).
O webhook valida a assinatura quando o segredo está configurado (401
se inválida), registra a transação em `payment_transactions`
(migration 0002) e aplica o efeito: plano aprovado atualiza
`establishments.plan`; agendamento pago marca o horário como pago e
lança a receita. Sem Supabase, apenas loga. Sem configuração, o
checkout responde 503 com mensagem clara.

## Publicar na Vercel

Este app fica na pasta `barberpro/` do repositório. Crie um projeto na
Vercel apontando para o repositório com **Root Directory = `barberpro`**
(framework Next.js, detectado sozinho) e cadastre as mesmas variáveis do
`.env.local`, com `NEXT_PUBLIC_DEMO_MODE=false`.

> Nunca commite o `.env.local` — ele já está no `.gitignore`.

## Estrutura

```
barber-system/
├── src/app/                 # landing, onboarding, login, auth/*, painel/*,
│                            # buscar, agendar, estabelecimento/[slug],
│                            # meus-agendamentos, api/*
├── src/components/          # ui.tsx, PlanSubscribeButton, WhatsAppStatus
├── src/lib/                 # store.ts (painel), public-client.ts e
│                            # public-server.ts (páginas públicas),
│                            # booking.ts e settings.ts (horários),
│                            # auth.ts, auth-server.ts, supabase*.ts,
│                            # whatsapp.ts, email.ts, payments.ts,
│                            # data.ts (demo), types.ts
├── src/middleware.ts        # proteção de /painel e /meus-agendamentos
├── supabase/migrations/     # 0001_init, 0002_payment_transactions, 0003_records_and_rls_fix
├── package.json
├── tailwind.config.js
└── .env.example
```

## O que ainda depende de credenciais do David

Nada no código precisa ser inventado — mas nada disso liga de verdade
sem as credenciais dele:

1. **Projeto Supabase** — criar o projeto, rodar as 3 migrations e
   preencher URL, anon key e service role no `.env.local` (e no
   deploy). Sem isso, o app fica em modo demo.
2. **WhatsApp** — token do provedor escolhido (Cloud API, Evolution
   ou Z-API) + número/instância.
3. **Pagamento** — access token do Mercado Pago ou API key do Asaas
   (+ webhook secret/token) e cadastro do webhook no provedor.
4. **E-mail transacional** — API key do Resend ou credenciais SMTP
   (opcional; o Supabase Auth já cobre confirmação e recuperação).
5. **Deploy** — publicar (ex.: Vercel) com as mesmas envs do
   `.env.local`, configurar Site URL/Redirect URLs no Supabase e o
   webhook no provedor de pagamento.

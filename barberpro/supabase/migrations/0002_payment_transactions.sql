-- BarberPro — migration 0002: transações de pagamento
-- Registra checkouts de plano e pagamentos de agendamento confirmados
-- via webhook (Mercado Pago / Asaas). Ver src/lib/payments.ts e
-- src/app/api/payments/webhook/route.ts.
create table if not exists public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid references public.establishments(id) on delete set null,
  appointment_id uuid references public.appointments(id) on delete set null,
  provider text not null check (provider in ('mercadopago', 'asaas')),
  provider_payment_id text not null,
  type text not null check (type in ('plan', 'appointment')),
  plan_id text,
  amount_cents integer not null check (amount_cents >= 0),
  currency text not null default 'BRL',
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'cancelled', 'refunded', 'unknown')),
  payer_email text,
  raw_event jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, provider_payment_id)
);
create index if not exists idx_payment_transactions_establishment
  on public.payment_transactions (establishment_id);
create index if not exists idx_payment_transactions_appointment
  on public.payment_transactions (appointment_id);
create index if not exists idx_payment_transactions_status
  on public.payment_transactions (status);

alter table public.payment_transactions enable row level security;
-- Leitura/escrita apenas via service role (webhook) ou pelo dono do
-- estabelecimento (claim app_metadata.establishment_id no JWT).
create policy "owner reads own payment transactions"
  on public.payment_transactions for select
  using ((auth.jwt() -> 'app_metadata' ->> 'establishment_id')::uuid = establishment_id);
create policy "service role manages payment transactions"
  on public.payment_transactions for all
  using (auth.role() = 'service_role');

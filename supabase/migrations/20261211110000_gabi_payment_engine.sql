-- Gabi AI — Fase 6: Payment Engine (adaptador sobre o Mercado Pago já existente). Somente acréscimos.

-- ---------- Segredo da assinatura das notificações (fica só no backend)
alter table public.workspace_secrets add column if not exists mp_webhook_secret text;
create or replace function public.set_secrets(p jsonb) returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare w uuid := public.my_workspace();
begin
  if w is null then raise exception 'sem workspace'; end if;
  insert into workspace_secrets(workspace_id) values (w) on conflict do nothing;
  update workspace_secrets set
    mp_access_token = case when p ? 'mp_access_token' then nullif(p->>'mp_access_token','') else mp_access_token end,
    mp_webhook_secret = case when p ? 'mp_webhook_secret' then nullif(p->>'mp_webhook_secret','') else mp_webhook_secret end,
    openai_key      = case when p ? 'openai_key' then nullif(p->>'openai_key','') else openai_key end,
    openai_model    = coalesce(nullif(p->>'openai_model',''), openai_model),
    evolution_url   = case when p ? 'evolution_url' then nullif(rtrim(p->>'evolution_url','/'),'') else evolution_url end,
    evolution_key   = case when p ? 'evolution_key' then nullif(p->>'evolution_key','') else evolution_key end,
    updated_at = now()
  where workspace_id = w;
  return public.secrets_status();
end $function$;
create or replace function public.secrets_status() returns jsonb language sql stable security definer set search_path to 'public' as $function$
  select jsonb_build_object(
    'mp', coalesce(s.mp_access_token is not null,false),
    'mp_webhook', coalesce(s.mp_webhook_secret is not null,false),
    'openai', coalesce(s.openai_key is not null,false),
    'openai_model', coalesce(s.openai_model,'gpt-4o-mini'),
    'evolution', coalesce(s.evolution_url is not null and s.evolution_key is not null,false),
    'evolution_url', s.evolution_url)
  from (select 1) x left join workspace_secrets s on s.workspace_id = public.my_workspace()
$function$;

-- ---------- Estado financeiro (independente do status bruto do gateway)
alter table public.payments add column if not exists financial_status text not null default 'PENDING';
alter table public.payments add column if not exists last_checked_at timestamptz;
alter table public.payments add column if not exists last_error text;
do $$ begin
  alter table public.payments add constraint payments_financial_status_check
    check (financial_status in ('PENDING','APPROVED','EXPIRED','CANCELLED','REFUNDED','REJECTED','ERROR'));
exception when duplicate_object then null; end $$;
update public.payments set financial_status = case status
  when 'approved' then 'APPROVED' when 'divergente' then 'ERROR' when 'rejected' then 'REJECTED' when 'refunded' then 'REFUNDED'
  when 'charged_back' then 'REFUNDED' when 'cancelled' then 'CANCELLED' when 'expired' then 'EXPIRED' else 'PENDING' end
where financial_status = 'PENDING' and status <> 'pending';

create or replace function public.payments_transicao_valida() returns trigger language plpgsql as $$
begin
  if new.financial_status = old.financial_status then return new; end if;
  if (old.financial_status, new.financial_status) in (
    ('PENDING','APPROVED'),('PENDING','EXPIRED'),('PENDING','CANCELLED'),('PENDING','REJECTED'),('PENDING','ERROR'),
    ('ERROR','APPROVED'),('ERROR','PENDING'),('ERROR','EXPIRED'),('ERROR','CANCELLED'),('ERROR','REJECTED'),('ERROR','REFUNDED'),
    ('EXPIRED','APPROVED'),('CANCELLED','APPROVED'),          -- pagou depois de vencer/cancelar: o dinheiro entrou, vale o real
    ('APPROVED','REFUNDED'),('APPROVED','ERROR')               -- aprovado só sai para reembolso (ou erro de conferência)
  ) then return new; end if;
  raise exception 'transição financeira não permitida: % → %', old.financial_status, new.financial_status using errcode = 'check_violation';
end $$;
drop trigger if exists payments_transicao on public.payments;
create trigger payments_transicao before update of financial_status on public.payments for each row execute function public.payments_transicao_valida();

-- ---------- Log financeiro (auditoria + proteção contra notificação repetida)
create table if not exists public.payment_events (
  id bigint generated always as identity primary key,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  order_id text,
  mp_payment_id text,
  source text not null check (source in ('create','webhook','reconcile','tool','cancel','renew','test')),
  event_key text unique,                         -- x-request-id do aviso: o mesmo aviso só é processado uma vez
  signature text check (signature in ('valid','invalid','not_configured','absent')),
  gateway_status text,
  status_before text,
  status_after text,
  amount_cents integer,
  ok boolean not null,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists payment_events_order on public.payment_events (workspace_id, order_id, created_at desc);
create index if not exists payment_events_ws on public.payment_events (workspace_id, created_at desc);
alter table public.payment_events enable row level security;
drop policy if exists "payment_events: dono lê" on public.payment_events;
create policy "payment_events: dono lê" on public.payment_events for select to authenticated using (workspace_id = public.my_workspace());

-- ---------- Gateway de homologação (só para cobranças de teste "teste_…": nada vai ao Mercado Pago)
create table if not exists public.gateway_test_payments (
  payment_id text primary key,
  status text not null default 'pending',
  status_detail text,
  transaction_amount numeric(12,2) not null,
  external_reference text not null,
  fail boolean not null default false,           -- simula falha de comunicação
  updated_at timestamptz not null default now()
);
alter table public.gateway_test_payments enable row level security;   -- sem políticas: só o servidor acessa

-- ---------- Visão no formato da Gabi
create or replace view public.gabi_payments with (security_invoker = on) as
select p.workspace_id, p.mp_payment_id as payment_id, p.order_id, p.transaction_reference, p.amount_cents as amount, p.pix_copy_paste,
  p.expiration_date, p.financial_status as payment_status, p.status as gateway_status, p.status_detail, o.lead_id as customer_id,
  p.confirmed_at, p.last_checked_at, p.created_at, p.updated_at
from public.payments p join public.orders o on o.workspace_id = p.workspace_id and o.id = p.order_id;

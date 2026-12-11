-- Gabi AI — Fase 5: Sales Engine. Somente acréscimos. O motor de pagamentos não é alterado:
-- o gatilho abaixo só LÊ a mudança de status do pedido para atualizar oferta e funil.

-- ---------- Ofertas
create table if not exists public.offers (
  id uuid primary key default gen_random_uuid(),                       -- offer_id
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id text not null,                                               -- customer_id
  agent_id text,
  content_ids text[] not null check (cardinality(content_ids) >= 1),   -- "c:<uuid>" (conteúdos) ou id de produto antigo
  items jsonb not null default '[]',                                   -- nomes e preços no momento da oferta
  offer_type text not null check (offer_type in ('PHOTO','VIDEO','PACK','PRODUCT','BUNDLE','PROMO','UPSELL','ALTERNATIVE')),
  original_value integer not null check (original_value > 0),
  offered_value integer not null check (offered_value > 0),
  customer_value integer,                                              -- última proposta do cliente
  offer_status text not null default 'PRESENTED'
    check (offer_status in ('PRESENTED','NEGOTIATING','ACCEPTED','REJECTED','EXPIRED','CONVERTED','CANCELLED','SUPERSEDED')),
  expiration_date timestamptz not null,
  order_id text,
  rounds integer not null default 0,
  recovery_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint offers_value_le_original check (offered_value <= original_value)
);
create index if not exists offers_lead on public.offers (workspace_id, lead_id, created_at desc);
create index if not exists offers_open on public.offers (offer_status, expiration_date) where offer_status in ('PRESENTED','NEGOTIATING','ACCEPTED');
create index if not exists offers_order on public.offers (workspace_id, order_id);
alter table public.offers enable row level security;
drop policy if exists "offers: dono lê" on public.offers;
create policy "offers: dono lê" on public.offers for select to authenticated using (workspace_id = public.my_workspace());
drop trigger if exists offers_touch on public.offers;
create trigger offers_touch before update on public.offers for each row execute function public.touch_updated_at();

-- ---------- Histórico da negociação
create table if not exists public.negotiation_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id text not null,
  offer_id uuid references public.offers(id) on delete set null,
  situation text not null check (situation in ('CLIENTE_INTERESSADO','CLIENTE_INDECISO','ORCAMENTO_BAIXO','CONTRAPROPOSTA','ACEITACAO','RECUSA','SOLICITACAO_DE_DESCONTO','OFERTA_APRESENTADA','CANCELAMENTO','RETOMADA','UPSELL','COMBINACAO')),
  customer_value integer,
  system_value integer,
  decision text,                                                       -- accept / counter / alternative / refuse / present / cancel / reminder
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists negotiation_lead on public.negotiation_events (workspace_id, lead_id, created_at desc);
alter table public.negotiation_events enable row level security;
drop policy if exists "negotiation: dono lê" on public.negotiation_events;
create policy "negotiation: dono lê" on public.negotiation_events for select to authenticated using (workspace_id = public.my_workspace());

-- ---------- Funil comercial (independente do estado da conversa e do status financeiro)
alter table public.conversations add column if not exists sales_stage text not null default 'LEAD';
do $$ begin
  alter table public.conversations add constraint conversations_sales_stage_check check (sales_stage in
    ('LEAD','INTERESTED','OFFER_PRESENTED','NEGOTIATING','OFFER_ACCEPTED','ORDER_CREATED','PAYMENT_PENDING','PURCHASE_COMPLETED','LOST'));
exception when duplicate_object then null; end $$;
create table if not exists public.sales_stage_history (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id text not null,
  from_stage text,
  to_stage text not null,
  reason text,
  offer_id uuid,
  order_id text,
  created_at timestamptz not null default now()
);
create index if not exists stage_hist_lead on public.sales_stage_history (workspace_id, lead_id, created_at desc);
alter table public.sales_stage_history enable row level security;
drop policy if exists "stages: dono lê" on public.sales_stage_history;
create policy "stages: dono lê" on public.sales_stage_history for select to authenticated using (workspace_id = public.my_workspace());

create or replace function public.set_sales_stage(p_ws uuid, p_lead text, p_stage text, p_reason text, p_offer uuid default null, p_order text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare cur text;
begin
  select sales_stage into cur from public.conversations where workspace_id = p_ws and lead_id = p_lead;
  if cur is null or cur = p_stage then return; end if;
  update public.conversations set sales_stage = p_stage where workspace_id = p_ws and lead_id = p_lead;
  insert into public.sales_stage_history (workspace_id, lead_id, from_stage, to_stage, reason, offer_id, order_id)
  values (p_ws, p_lead, cur, p_stage, p_reason, p_offer, p_order);
end $$;
revoke all on function public.set_sales_stage(uuid, text, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.set_sales_stage(uuid, text, text, text, uuid, text) to service_role;

-- Pedido criado / pago / expirado → oferta e funil acompanham (pagamento continua sendo decidido só pelo motor de pagamentos)
create or replace function public.sales_on_order() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.lead_id is null then return new; end if;
  if tg_op = 'INSERT' and new.status = 'pendente' then
    perform public.set_sales_stage(new.workspace_id, new.lead_id, 'ORDER_CREATED', 'pedido criado', null, new.id);
    perform public.set_sales_stage(new.workspace_id, new.lead_id, 'PAYMENT_PENDING', 'aguardando pagamento', null, new.id);
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status then
    if new.status = 'pago' then
      update public.offers set offer_status = 'CONVERTED' where workspace_id = new.workspace_id and order_id = new.id and offer_status <> 'CONVERTED';
      perform public.set_sales_stage(new.workspace_id, new.lead_id, 'PURCHASE_COMPLETED', 'pagamento confirmado', null, new.id);
    elsif new.status in ('expirado','cancelado') then
      update public.offers set offer_status = 'EXPIRED' where workspace_id = new.workspace_id and order_id = new.id and offer_status = 'ACCEPTED';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists orders_sales on public.orders;
create trigger orders_sales after insert or update of status on public.orders for each row execute function public.sales_on_order();

-- ---------- Preferência de contato (não receber mensagens de retomada)
alter table public.leads add column if not exists do_not_contact boolean not null default false;
alter table public.leads add column if not exists do_not_contact_at timestamptz;

-- ---------- Indicadores (ticket médio etc.) — respeita as regras de acesso de quem consulta
create or replace function public.get_sales_metrics(p_ws uuid, p_days integer default 30)
returns jsonb language sql stable security invoker set search_path = '' as $$
with paid as (
  select o.* from public.orders o where o.workspace_id = p_ws and o.status = 'pago' and o.paid_at >= now() - make_interval(days => p_days)
), items as (
  select oi.* from public.order_items oi join paid p on p.workspace_id = oi.workspace_id and p.id = oi.order_id
), off as (
  select * from public.offers where workspace_id = p_ws and created_at >= now() - make_interval(days => p_days)
), per_customer as (
  select lead_id, count(*) n, sum(amount_cents + coalesce(bump_cents,0)) revenue from paid group by lead_id
)
select jsonb_build_object(
  'days', p_days,
  'orders_paid', (select count(*) from paid),
  'revenue_cents', (select coalesce(sum(amount_cents + coalesce(bump_cents,0)),0) from paid),
  'avg_ticket_cents', (select coalesce(round(avg(amount_cents + coalesce(bump_cents,0))),0) from paid),
  'top_products', (select coalesce(jsonb_agg(x order by x.qty desc, x.revenue desc), '[]') from (
      select name, kind, count(*) qty, sum(agreed_price_cents) revenue from items group by name, kind order by count(*) desc, sum(agreed_price_cents) desc limit 5) x),
  'discounts', jsonb_build_object(
      'total_cents', (select coalesce(sum(greatest(list_price_cents - agreed_price_cents, 0)),0) from items),
      'items_with_discount', (select count(*) from items where agreed_price_cents < list_price_cents),
      'avg_pct', (select coalesce(round(avg(100.0 * (list_price_cents - agreed_price_cents) / nullif(list_price_cents,0)) filter (where agreed_price_cents < list_price_cents), 1), 0) from items)),
  'offers', jsonb_build_object(
      'total', (select count(*) from off),
      'converted', (select count(*) from off where offer_status = 'CONVERTED'),
      'rejected', (select count(*) from off where offer_status = 'REJECTED'),
      'open', (select count(*) from off where offer_status in ('PRESENTED','NEGOTIATING','ACCEPTED') and expiration_date > now()),
      'conversion_pct', (select coalesce(round(100.0 * count(*) filter (where offer_status = 'CONVERTED') / nullif(count(*) filter (where offer_status <> 'SUPERSEDED'),0), 1), 0) from off)),
  'conversion_by_type', (select coalesce(jsonb_object_agg(offer_type, jsonb_build_object('offers', n, 'converted', c, 'pct', round(100.0 * c / nullif(n,0), 1))), '{}') from (
      select offer_type, count(*) filter (where offer_status <> 'SUPERSEDED') n, count(*) filter (where offer_status = 'CONVERTED') c from off group by offer_type) t),
  'recurring_customers', (select count(*) from per_customer where n >= 2),
  'customers', (select count(*) from per_customer),
  'revenue_per_customer_cents', (select coalesce(round(avg(revenue)),0) from per_customer),
  'top_customers', (select coalesce(jsonb_agg(jsonb_build_object('lead_id', lead_id, 'orders', n, 'revenue_cents', revenue) order by revenue desc), '[]') from (select * from per_customer order by revenue desc limit 5) c),
  'pending_payments', (select count(*) from public.orders where workspace_id = p_ws and status = 'pendente' and created_at >= now() - make_interval(days => p_days)),
  'funnel', (select coalesce(jsonb_object_agg(sales_stage, n), '{}') from (select sales_stage, count(*) n from public.conversations where workspace_id = p_ws group by sales_stage) f)
)
$$;
revoke all on function public.get_sales_metrics(uuid, integer) from public, anon;
grant execute on function public.get_sales_metrics(uuid, integer) to authenticated, service_role;

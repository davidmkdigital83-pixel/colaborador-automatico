-- Gabi AI — Fase 7: Delivery Engine. Somente acréscimos (nenhum dado apagado).

-- ---------- Estado detalhado de cada arquivo (a coluna antiga "status" continua, derivada do novo estado)
alter table public.deliveries add column if not exists state text not null default 'QUEUED';
alter table public.deliveries add column if not exists provider text;
alter table public.deliveries add column if not exists idempotency_key text;
alter table public.deliveries add column if not exists next_attempt_at timestamptz;
alter table public.deliveries add column if not exists lease_until timestamptz;
alter table public.deliveries add column if not exists outbox_id bigint;
alter table public.deliveries add column if not exists marker text;
alter table public.deliveries add column if not exists accepted_at timestamptz;
alter table public.deliveries add column if not exists delivered_at timestamptz;
alter table public.deliveries add column if not exists read_at timestamptz;
alter table public.deliveries add column if not exists failure_kind text;
alter table public.deliveries add column if not exists resend_count integer not null default 0;
do $$ begin
  alter table public.deliveries add constraint deliveries_state_check check (state in
    ('QUEUED','PROCESSING','ACCEPTED','SENT','DELIVERED','READ','RETRYING','UNKNOWN','FAILED'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.deliveries add constraint deliveries_failure_kind_check check (failure_kind is null or failure_kind in ('transient','permanent'));
exception when duplicate_object then null; end $$;

-- estado honesto para o que já existe: "enviado" sem id de mensagem nunca foi comprovado
update public.deliveries set state = case
  when status = 'enviado' and external_message_id is not null then 'SENT'
  when status = 'enviado' then 'ACCEPTED'
  when status = 'enviando' then 'UNKNOWN'
  when status = 'falhou' and attempts >= 5 then 'FAILED'
  when status = 'falhou' then 'RETRYING'
  else 'QUEUED' end
where state = 'QUEUED';
update public.deliveries set idempotency_key = workspace_id::text || ':' || order_id || ':' || content_id::text where idempotency_key is null;
create unique index if not exists deliveries_idempotency on public.deliveries (idempotency_key);
create index if not exists deliveries_due on public.deliveries (state, next_attempt_at) where state in ('QUEUED','RETRYING');
create index if not exists deliveries_lease on public.deliveries (state, lease_until) where state = 'PROCESSING';
create index if not exists deliveries_extmsg on public.deliveries (external_message_id);

create or replace function public.deliveries_sync_status() returns trigger language plpgsql as $$
begin
  new.idempotency_key := coalesce(new.idempotency_key, new.workspace_id::text || ':' || new.order_id || ':' || new.content_id::text);
  new.status := case new.state
    when 'QUEUED' then 'pendente' when 'RETRYING' then 'pendente'
    when 'PROCESSING' then 'enviando' when 'ACCEPTED' then 'enviando' when 'UNKNOWN' then 'enviando'
    when 'FAILED' then 'falhou' else 'enviado' end;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists deliveries_sync on public.deliveries;
create trigger deliveries_sync before insert or update of state on public.deliveries for each row execute function public.deliveries_sync_status();

-- ---------- Tentativas (observabilidade: sem URLs, tokens ou conteúdo)
create table if not exists public.delivery_attempts (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  delivery_id uuid not null references public.deliveries(id) on delete cascade,
  order_id text not null,
  lead_id text,
  content_id uuid,
  content_type text,
  attempt integer not null,
  provider text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms integer,
  result text,                       -- accepted / sent / failed / unknown / blocked / verified / not_found
  state_after text,
  provider_message_id text,
  error text
);
create index if not exists delivery_attempts_delivery on public.delivery_attempts (delivery_id, id desc);
create index if not exists delivery_attempts_order on public.delivery_attempts (workspace_id, order_id, id desc);
alter table public.delivery_attempts enable row level security;
drop policy if exists "delivery_attempts: dono lê" on public.delivery_attempts;
create policy "delivery_attempts: dono lê" on public.delivery_attempts for select to authenticated using (workspace_id = public.my_workspace());

-- ---------- Outbox: a autorização de entrega nasce na MESMA transação em que o pedido vira pago
create or replace function public.deliveries_on_order_status() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is not distinct from old.status then return new; end if;
  if new.status = 'pago' then
    insert into public.deliveries (workspace_id, order_id, lead_id, content_id, state, idempotency_key)
    select distinct new.workspace_id, new.id, new.lead_id, c.id, 'QUEUED', new.workspace_id::text || ':' || new.id || ':' || c.id::text
    from public.order_items oi
    left join public.content_pack_items pi on pi.pack_id = oi.content_id
    join public.contents c on c.id = coalesce(pi.item_id, oi.content_id) and c.workspace_id = new.workspace_id and c.kind in ('PHOTO','VIDEO')
    where oi.workspace_id = new.workspace_id and oi.order_id = new.id and oi.content_id is not null and new.lead_id is not null
    on conflict do nothing;
  elsif old.status = 'pago' and new.status in ('reembolsado','estorno','divergente','cancelado') then
    -- pagamento revertido: o que ainda não saiu não sai mais
    update public.deliveries set state = 'FAILED', failure_kind = 'permanent', last_error = 'pagamento_revertido'
    where workspace_id = new.workspace_id and order_id = new.id and state in ('QUEUED','RETRYING');
  end if;
  return new;
end $$;
drop trigger if exists orders_deliveries on public.orders;
create trigger orders_deliveries after update of status on public.orders for each row execute function public.deliveries_on_order_status();

-- ---------- Tamanho e formato do arquivo no Storage (só o servidor chama)
create or replace function public.content_file_info(p_path text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('size', (metadata->>'size')::bigint, 'mimetype', metadata->>'mimetype')
  from storage.objects where bucket_id = 'conteudo' and name = p_path
$$;
revoke all on function public.content_file_info(text) from public, anon, authenticated;
grant execute on function public.content_file_info(text) to service_role;

-- ---------- Estado do pedido coerente com a entrega (SENT ≠ DELIVERED)
create or replace view public.gabi_orders with (security_invoker = on) as
select o.workspace_id, o.id as order_id, o.lead_id as customer_id, o.amount_cents + coalesce(o.bump_cents,0) as agreed_amount,
  coalesce((o.items->>'list_cents')::int, o.amount_cents + coalesce(o.bump_cents,0)) as total_amount, o.status as raw_status,
  case
    when o.status = 'pendente' then 'AWAITING_PAYMENT'
    when o.status in ('expirado','substituido') then 'EXPIRED'
    when o.status = 'cancelado' then 'CANCELLED'
    when o.status = 'divergente' then 'PAYMENT_MISMATCH'
    when o.status in ('reembolsado','estorno') then 'REFUNDED'
    when o.status = 'pago' then case
      when d.total = 0 then 'PAID'
      when d.em_andamento > 0 then 'DELIVERING'
      when d.falhou = d.total then 'DELIVERY_FAILED'
      when d.falhou > 0 then 'PARTIALLY_DELIVERED'
      when d.confirmado = d.total then 'DELIVERED'
      else 'SENT' end                                   -- enviado, sem confirmação de recebimento no aparelho
    else 'DRAFT' end as order_state,
  case when o.status = 'pago' then 'approved' when o.status = 'pendente' then 'pending' when o.status in ('reembolsado','estorno') then 'refunded'
       when o.status = 'divergente' then 'mismatch' else 'not_paid' end as payment_status,
  o.created_at, o.paid_at
from public.orders o
left join lateral (select count(*) total,
  count(*) filter (where state in ('QUEUED','PROCESSING','ACCEPTED','RETRYING','UNKNOWN')) em_andamento,
  count(*) filter (where state = 'FAILED') falhou,
  count(*) filter (where state in ('DELIVERED','READ')) confirmado
  from public.deliveries x where x.workspace_id = o.workspace_id and x.order_id = o.id) d on true;

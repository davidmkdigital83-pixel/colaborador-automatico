-- ===== CRM do painel: funil por lead, etiquetas e anotações =====
-- Só ACRESCENTA objetos. Não altera leads, conversas, pedidos nem o funil da IA (conversations.sales_stage),
-- que decide o comportamento dos bots e continua sendo escrito só pelo motor.

-- Etapa movida à mão. Vale enquanto a IA não registrar uma mudança nova (auto_ref = última linha do histórico da IA na hora do movimento).
create table if not exists public.crm_cards (
  workspace_id uuid not null default public.my_workspace() references public.workspaces(id) on delete cascade,
  lead_id text not null,
  stage text check (stage in ('novo','interessado','proposta','perdido')),
  auto_ref bigint not null default 0,
  lost_reason text check (char_length(lost_reason) <= 200),
  tags text[] not null default '{}' check (cardinality(tags) <= 20),
  moved_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, lead_id)
);

create table if not exists public.crm_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null default public.my_workspace() references public.workspaces(id) on delete cascade,
  lead_id text not null,
  kind text not null default 'nota' check (kind in ('nota','etapa')),
  text text not null check (char_length(text) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists crm_notes_lead on public.crm_notes (workspace_id, lead_id, created_at desc);
create index if not exists orders_lead on public.orders (workspace_id, lead_id);

alter table public.crm_cards enable row level security;
alter table public.crm_notes enable row level security;
drop policy if exists "crm_cards: dono gerencia" on public.crm_cards;
create policy "crm_cards: dono gerencia" on public.crm_cards for all to authenticated
  using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());
drop policy if exists "crm_notes: dono gerencia" on public.crm_notes;
create policy "crm_notes: dono gerencia" on public.crm_notes for all to authenticated
  using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());
revoke all on public.crm_cards, public.crm_notes from anon;
grant select, insert, update, delete on public.crm_cards, public.crm_notes to authenticated;

-- Um lead por linha, já com a etapa que vale. security_invoker: quem consulta só vê a própria conta.
create or replace view public.crm_funil with (security_invoker = true) as
select l.workspace_id, l.id as lead_id, l.name, l.agent_id, l.platform, l.chat_id, l.source, l.started_at,
  l.blocked, l.do_not_contact,
  c.id as conversation_id, c.handler, c.attention, c.sales_stage,
  coalesce(c.last_message_at, c.updated_at, l.last_seen, l.started_at) as last_at,
  case when m.manual then k.stage else a.auto_stage end as stage,
  m.manual,
  case when m.manual and k.stage = 'perdido' then k.lost_reason end as lost_reason,
  coalesce(k.tags, '{}') as tags,
  o.paid_cents, o.paid_orders, o.pending_cents
from public.leads l
left join public.conversations c on c.workspace_id = l.workspace_id and c.lead_id = l.id
left join public.crm_cards k on k.workspace_id = l.workspace_id and k.lead_id = l.id
left join lateral (select max(h.id) as ref from public.sales_stage_history h
  where h.workspace_id = l.workspace_id and h.lead_id = l.id) h on true
cross join lateral (select k.stage is not null and k.auto_ref = coalesce(h.ref, 0) as manual) m
cross join lateral (select case coalesce(c.sales_stage, 'LEAD')
  when 'INTERESTED' then 'interessado'
  when 'OFFER_PRESENTED' then 'proposta' when 'NEGOTIATING' then 'proposta'
  when 'OFFER_ACCEPTED' then 'pagamento' when 'ORDER_CREATED' then 'pagamento' when 'PAYMENT_PENDING' then 'pagamento'
  when 'PURCHASE_COMPLETED' then 'comprou' when 'LOST' then 'perdido' else 'novo' end as auto_stage) a
left join lateral (select
    coalesce(sum(x.amount_cents + coalesce(x.bump_cents, 0)) filter (where x.status = 'pago'), 0)::bigint as paid_cents,
    count(*) filter (where x.status = 'pago') as paid_orders,
    coalesce(sum(x.amount_cents + coalesce(x.bump_cents, 0)) filter (where x.status = 'pendente'), 0)::bigint as pending_cents
  from public.orders x where x.workspace_id = l.workspace_id and x.lead_id = l.id) o on true;
revoke all on public.crm_funil from public, anon;
grant select on public.crm_funil to authenticated;

-- Move o lead e registra na linha do tempo, tudo ou nada. "pagamento" e "comprou" vêm só do pedido real.
create or replace function public.crm_mover(p_lead text, p_stage text, p_reason text default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare ws uuid := public.my_workspace(); de text; ref bigint;
  nomes jsonb := '{"novo":"Novo contato","interessado":"Interessado","proposta":"Proposta","pagamento":"Aguardando pagamento","comprou":"Comprou","perdido":"Perdido"}';
  motivo text := nullif(btrim(p_reason), '');
begin
  if p_stage is null or p_stage not in ('novo','interessado','proposta','perdido') then
    raise exception 'etapa_automatica'; end if;
  select f.stage into de from public.crm_funil f where f.workspace_id = ws and f.lead_id = p_lead;
  if not found then raise exception 'lead_nao_encontrado'; end if;
  if de = p_stage then return; end if;
  select coalesce(max(h.id), 0) into ref from public.sales_stage_history h where h.workspace_id = ws and h.lead_id = p_lead;
  insert into public.crm_cards (workspace_id, lead_id, stage, auto_ref, lost_reason, moved_at)
  values (ws, p_lead, p_stage, ref, case when p_stage = 'perdido' then motivo end, now())
  on conflict (workspace_id, lead_id) do update set stage = excluded.stage, auto_ref = excluded.auto_ref,
    lost_reason = excluded.lost_reason, moved_at = excluded.moved_at, updated_at = now();
  insert into public.crm_notes (workspace_id, lead_id, kind, text)
  values (ws, p_lead, 'etapa', (nomes->>de) || ' → ' || (nomes->>p_stage) || case when p_stage = 'perdido' and motivo is not null then ' · ' || motivo else '' end);
end $$;
revoke all on function public.crm_mover(text, text, text) from public, anon;
grant execute on function public.crm_mover(text, text, text) to authenticated;

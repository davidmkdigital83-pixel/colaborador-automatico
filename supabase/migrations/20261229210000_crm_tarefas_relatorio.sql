-- ===== CRM: tarefas com lembrete e relatório de conversão =====
-- Só acrescenta objetos; o motor dos bots não muda.

create table if not exists public.crm_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null default public.my_workspace() references public.workspaces(id) on delete cascade,
  lead_id text not null,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  due_at timestamptz not null,
  done_at timestamptz,
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists crm_tasks_ws on public.crm_tasks (workspace_id, due_at);
create index if not exists crm_tasks_due on public.crm_tasks (due_at) where done_at is null and notified_at is null;
alter table public.crm_tasks enable row level security;
drop policy if exists "crm_tasks: dono gerencia" on public.crm_tasks;
create policy "crm_tasks: dono gerencia" on public.crm_tasks for all to authenticated
  using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());
revoke all on public.crm_tasks from anon;
grant select, insert, update, delete on public.crm_tasks to authenticated;

-- Aviso no WhatsApp do próprio dono (mesma fila e mesmas regras do notifyOwner do motor).
-- Só entra na fila com a extensão online: a fila descarta texto parado há mais de 10 min. Offline, tenta de novo por até 24 h.
create or replace function public.crm_lembretes() returns integer
language plpgsql security definer set search_path = '' as $$
declare t record; b record; n integer := 0;
begin
  for t in
    select k.id, k.workspace_id, k.title, l.name, l.bot_id
    from public.crm_tasks k join public.leads l on l.workspace_id = k.workspace_id and l.id = k.lead_id
    where k.done_at is null and k.notified_at is null and k.due_at <= now() and k.due_at > now() - interval '24 hours'
      and exists (select 1 from public.bots o where o.workspace_id = k.workspace_id and o.platform = 'whatsapp'
        and o.instance = 'ext' and o.last_seen > now() - interval '2 minutes')
    order by k.due_at limit 20 for update of k skip locked
  loop
    select o.id, x.num into b
    from public.bots o
    left join public.agents a on a.workspace_id = o.workspace_id and a.id = o.agent_id
    cross join lateral (select regexp_replace(coalesce(nullif(a.ai->>'notifyPhone', ''), o.username, ''), '\D', '', 'g') as num) x
    where o.workspace_id = t.workspace_id and o.platform = 'whatsapp' and o.instance = 'ext'
      and o.last_seen > now() - interval '2 minutes' and char_length(x.num) >= 10
      and coalesce(a.ai->>'notifyOwner', 'true') <> 'false'
    order by (o.id = t.bot_id) desc nulls last, o.last_seen desc limit 1;
    if not found then continue; end if;
    insert into public.wa_outbox (workspace_id, bot_id, chat_id, payload)
    values (t.workspace_id, b.id, b.num || '@c.us', jsonb_build_object('presence', 'nenhum', 'owner', true,
      'text', '⏰ Lembrete do CRM: ' || t.title || ' (' || coalesce(nullif(t.name, ''), 'cliente') || ')'));
    update public.crm_tasks set notified_at = now() where id = t.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.crm_lembretes() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    perform cron.schedule('crm-lembretes', '* * * * *', 'select public.crm_lembretes()');
  end if;
end $$;

-- Relatório dos leads que chegaram no período. security invoker: cada conta vê só os próprios dados.
-- "Chegou à etapa" usa a etapa mais avançada já alcançada (histórico da IA, etapa atual e pedidos).
create or replace function public.crm_relatorio(p_days integer default 30) returns jsonb
language sql stable security invoker set search_path = '' as $$
with base as (
  select f.*, greatest(
      case f.stage when 'interessado' then 2 when 'proposta' then 3 when 'pagamento' then 4 when 'comprou' then 5 else 1 end,
      coalesce((select max(case h.to_stage when 'INTERESTED' then 2 when 'OFFER_PRESENTED' then 3 when 'NEGOTIATING' then 3
        when 'OFFER_ACCEPTED' then 4 when 'ORDER_CREATED' then 4 when 'PAYMENT_PENDING' then 4 when 'PURCHASE_COMPLETED' then 5 else 1 end)
        from public.sales_stage_history h where h.workspace_id = f.workspace_id and h.lead_id = f.lead_id), 1),
      case when f.paid_orders > 0 then 5 when f.pending_cents > 0 then 4 else 1 end) as chegou,
    case when f.stage = 'perdido' then coalesce(f.lost_reason,
      case when not f.manual then (select h.reason from public.sales_stage_history h
        where h.workspace_id = f.workspace_id and h.lead_id = f.lead_id and h.to_stage = 'LOST' order by h.id desc limit 1) end,
      'Sem motivo informado') end as motivo
  from public.crm_funil f
  where f.workspace_id = public.my_workspace() and f.started_at >= now() - make_interval(days => least(greatest(p_days, 1), 3650))
)
select jsonb_build_object(
  'leads', count(*),
  'etapas', jsonb_build_array(count(*), count(*) filter (where chegou >= 2), count(*) filter (where chegou >= 3), count(*) filter (where chegou >= 4), count(*) filter (where chegou >= 5)),
  'receita_cents', coalesce(sum(paid_cents), 0),
  'aberto_cents', coalesce(sum(pending_cents), 0),
  'perdidos', count(*) filter (where stage = 'perdido'),
  'motivos', (select coalesce(jsonb_agg(jsonb_build_object('motivo', motivo, 'n', n) order by n desc, motivo), '[]') from (select motivo, count(*) n from base where motivo is not null group by motivo) m),
  'agentes', (select coalesce(jsonb_agg(jsonb_build_object('agent_id', agent_id, 'leads', n, 'compraram', c, 'receita_cents', r) order by r desc, n desc), '[]')
    from (select agent_id, count(*) n, count(*) filter (where chegou >= 5) c, sum(paid_cents) r from base group by agent_id) a)
) from base
$$;
revoke all on function public.crm_relatorio(integer) from public, anon;
grant execute on function public.crm_relatorio(integer) to authenticated;

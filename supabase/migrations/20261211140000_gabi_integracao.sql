-- Gabi AI — Fase 8: integração geral (rastreabilidade ponta a ponta + memória com validade).
-- Só ACRESCENTA colunas, tabela, índices e funções. Não apaga nem altera dados existentes.

-- 1) Rastreabilidade: um trace_id por interação (mensagem recebida → ferramentas → resposta → pedido → pagamento → entrega)
create table if not exists public.interaction_traces (
  trace_id text primary key,
  workspace_id uuid not null,
  lead_id text,
  bot_id uuid,
  conversation_id uuid,
  channel text,
  intents text[] not null default '{}',
  journey_state text,
  action text,
  tools jsonb not null default '[]'::jsonb,          -- [{tool, ok, ms, error}] — sem argumentos, sem segredos
  blocked jsonb not null default '[]'::jsonb,        -- validações que barraram algo neste turno
  replies_sent int not null default 0,
  attachments_sent int not null default 0,
  order_ids text[] not null default '{}',
  payment_ids text[] not null default '{}',
  outcome text not null default 'ok',                -- ok | sem_resposta | menor_bloqueado | parou | erro
  error text,
  ms int,
  created_at timestamptz not null default now()
);
create index if not exists interaction_traces_lead on public.interaction_traces (workspace_id, lead_id, created_at desc);
create index if not exists interaction_traces_orders on public.interaction_traces using gin (order_ids);
alter table public.interaction_traces enable row level security;
drop policy if exists "interaction_traces: dono lê" on public.interaction_traces;
create policy "interaction_traces: dono lê" on public.interaction_traces for select to authenticated using (workspace_id = public.my_workspace());

alter table public.messages   add column if not exists trace_id text;
alter table public.agent_logs add column if not exists trace_id text;
alter table public.orders     add column if not exists trace_id text;
create index if not exists messages_trace on public.messages (trace_id) where trace_id is not null;
create index if not exists agent_logs_trace on public.agent_logs (trace_id) where trace_id is not null;
create index if not exists orders_trace on public.orders (trace_id) where trace_id is not null;

-- Tudo o que pertence a uma interação, numa consulta (painel / auditoria). Só service_role ou o dono (RLS das tabelas vale).
create or replace function public.get_trace(p_trace text) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'trace', (select to_jsonb(t) from interaction_traces t where t.trace_id = p_trace),
    'messages', (select coalesce(jsonb_agg(jsonb_build_object('author', m.author, 'text', left(m.text, 300), 'at', m.created_at) order by m.created_at), '[]') from messages m where m.trace_id = p_trace),
    'decisions', (select coalesce(jsonb_agg(jsonb_build_object('action', a.action, 'ok', a.ok, 'at', a.created_at) order by a.id), '[]') from agent_logs a where a.trace_id = p_trace),
    'orders', (select coalesce(jsonb_agg(jsonb_build_object('order_id', o.id, 'status', o.status, 'amount_cents', o.amount_cents)), '[]') from orders o
               where o.id = any((select order_ids from interaction_traces where trace_id = p_trace)::text[]) or o.trace_id = p_trace),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('order_id', p.order_id, 'financial_status', p.financial_status, 'amount_cents', p.amount_cents)), '[]') from payments p
               where p.order_id = any((select order_ids from interaction_traces where trace_id = p_trace)::text[])),
    'deliveries', (select coalesce(jsonb_agg(jsonb_build_object('order_id', d.order_id, 'content_id', d.content_id, 'state', d.state, 'error', d.last_error)), '[]') from deliveries d
               where d.order_id = any((select order_ids from interaction_traces where trace_id = p_trace)::text[]))
  )
$$;
revoke all on function public.get_trace(text) from public, anon;
grant execute on function public.get_trace(text) to authenticated, service_role;

-- 2) Memória: permanente x temporária, validade, valor anterior (contradições) e origem
alter table public.customer_memory add column if not exists expires_at timestamptz;          -- null = permanente
alter table public.customer_memory add column if not exists previous_value text;             -- último valor substituído
alter table public.customer_memory add column if not exists source text;                     -- cliente_disse | ia | sistema
alter table public.customer_memory add column if not exists changes int not null default 0;  -- quantas vezes mudou

-- novas chaves temporárias: interesse do momento e orçamento informado (expiram sozinhas)
alter table public.customer_memory drop constraint if exists customer_memory_chaves;
alter table public.customer_memory add constraint customer_memory_chaves check (key in
  ('nome','communication_style','preferences','interests','relevant_information','last_interaction_summary','current_interest','budget_hint')) not valid;

-- leitura sem os itens vencidos (contrato da função mantido: devolve {chave: valor})
create or replace function public.get_customer_memory(p_ws uuid, p_customer text) returns jsonb
language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from customer_memory
  where workspace_id = p_ws and lead_id = p_customer and (expires_at is null or expires_at > now())
$$;

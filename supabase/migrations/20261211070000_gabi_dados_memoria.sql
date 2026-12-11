-- Gabi AI — Fase 2 (arquitetura de dados e memória). Somente adições: nada é apagado ou recriado.
-- Reutiliza: leads (= customers), conversations, messages, orders, sessions, agents.ai (= agent_settings),
-- contents/content_pack_items/order_items/payments/deliveries/customer_memory/agent_logs (criadas em 20261211050000).

-- 1) Cliente único por canal (o mesmo número no mesmo bot nunca vira dois clientes)
create unique index if not exists leads_canal_unico on public.leads (workspace_id, bot_id, chat_id) where bot_id is not null;
create index if not exists leads_chat on public.leads (workspace_id, chat_id);

-- 2) Mensagens: id externo (WhatsApp/Telegram) para não duplicar quando o webhook repete; direção e tipo
alter table public.messages add column if not exists external_message_id text;
alter table public.messages add column if not exists message_type text not null default 'text';
alter table public.messages add column if not exists direction text generated always as (case when author = 'lead' then 'in' else 'out' end) stored;
create unique index if not exists messages_externo_unico on public.messages (workspace_id, external_message_id) where external_message_id is not null;
create index if not exists messages_conversa on public.messages (conversation_id, created_at);

-- 3) Conversas: etapa atual da jornada e última mensagem
alter table public.conversations add column if not exists current_stage text;
alter table public.conversations add column if not exists last_message_at timestamptz;

-- 4) Pagamentos: referência, copia e cola, vencimento e confirmação (nenhum token é guardado aqui)
alter table public.payments add column if not exists transaction_reference text;
alter table public.payments add column if not exists pix_copy_paste text;
alter table public.payments add column if not exists expiration_date timestamptz;
alter table public.payments add column if not exists confirmed_at timestamptz;

-- 5) Entregas: id da mensagem que levou o arquivo
alter table public.deliveries add column if not exists external_message_id text;

-- 6) Memória: só os campos previstos (sem dados sensíveis); NOT VALID preserva linhas antigas
alter table public.customer_memory add constraint customer_memory_chaves check (key in
  ('nome','communication_style','preferences','interests','relevant_information','last_interaction_summary')) not valid;

-- 7) Estados do pedido + regras de transição (só pedidos criados pelo bot; o painel não é afetado)
create or replace function public.orders_transicao_valida() returns trigger language plpgsql as $$
begin
  if new.origin is distinct from 'bot' or new.status = old.status then return new; end if;
  if (old.status, new.status) in (
    ('pendente','pago'),('pendente','expirado'),('pendente','substituido'),('pendente','divergente'),('pendente','cancelado'),
    ('expirado','pago'),('substituido','pago'),          -- Pix antigo pago depois: o cliente pagou, entrega
    ('expirado','cancelado'),('divergente','cancelado'),
    ('pago','reembolsado'),('pago','estorno')
  ) then return new; end if;
  raise exception 'transição de pedido não permitida: % → %', old.status, new.status using errcode = 'check_violation';
end $$;
drop trigger if exists orders_transicao on public.orders;
create trigger orders_transicao before update of status on public.orders for each row execute function public.orders_transicao_valida();

-- Estado da Gabi (DRAFT … DELIVERY_FAILED) calculado a partir do pedido e das entregas
create or replace view public.gabi_orders with (security_invoker = on) as
select o.workspace_id, o.id as order_id, o.lead_id as customer_id, o.amount_cents + coalesce(o.bump_cents,0) as agreed_amount,
  coalesce((o.items->>'list_cents')::int, o.amount_cents + coalesce(o.bump_cents,0)) as total_amount, o.status as raw_status,
  case
    when o.status = 'pendente' then 'AWAITING_PAYMENT'
    when o.status in ('expirado','substituido') then 'EXPIRED'
    when o.status in ('cancelado') then 'CANCELLED'
    when o.status = 'divergente' then 'PAYMENT_MISMATCH'
    when o.status in ('reembolsado','estorno') then 'REFUNDED'
    when o.status = 'pago' then case
      when d.total = 0 then 'PAID'
      when d.falhou_final > 0 then 'DELIVERY_FAILED'
      when d.enviado = d.total then 'DELIVERED'
      else 'DELIVERING' end
    else 'DRAFT' end as order_state,
  case when o.status = 'pago' then 'approved' when o.status = 'pendente' then 'pending' when o.status in ('reembolsado','estorno') then 'refunded'
       when o.status = 'divergente' then 'mismatch' else 'not_paid' end as payment_status,
  o.created_at, o.paid_at
from public.orders o
left join lateral (select count(*) total, count(*) filter (where status = 'enviado') enviado,
  count(*) filter (where status = 'falhou' and attempts >= 5) falhou_final
  from public.deliveries x where x.workspace_id = o.workspace_id and x.order_id = o.id) d on true;

-- Cliente no formato da Gabi (visão sobre leads; não duplica dados)
create or replace view public.customers with (security_invoker = on) as
select l.workspace_id, l.id, l.chat_id as whatsapp_number, l.platform as channel, l.name, l.started_at as first_contact, l.last_seen as last_contact,
  case when l.blocked then 'blocked' else 'active' end as customer_status, l.bot_id, l.agent_id
from public.leads l;

-- 8) Funções de memória (security invoker: respeitam as regras de acesso de quem chama)
create or replace function public.get_customer_memory(p_ws uuid, p_customer text) returns jsonb
language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from customer_memory where workspace_id = p_ws and lead_id = p_customer
$$;
create or replace function public.save_customer_memory(p_ws uuid, p_customer text, p_data jsonb) returns integer
language plpgsql security invoker set search_path = public as $$
declare k text; v text; n int := 0; canon text;
begin
  for k, v in select * from jsonb_each_text(coalesce(p_data, '{}'::jsonb)) loop
    canon := case k when 'preferencias' then 'preferences' when 'interesses' then 'interests' when 'observacoes' then 'relevant_information'
      when 'estilo' then 'communication_style' when 'resumo' then 'last_interaction_summary' else k end;
    continue when canon not in ('nome','communication_style','preferences','interests','relevant_information','last_interaction_summary');
    continue when v is null or length(btrim(v)) = 0;
    insert into customer_memory (workspace_id, lead_id, key, value, updated_at) values (p_ws, p_customer, canon, left(v, 300), now())
      on conflict (workspace_id, lead_id, key) do update set value = excluded.value, updated_at = now();
    n := n + 1;
  end loop;
  return n;
end $$;
create or replace function public.get_customer_preferences(p_ws uuid, p_customer text) returns jsonb
language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from customer_memory
  where workspace_id = p_ws and lead_id = p_customer and key in ('communication_style','preferences','interests')
$$;
create or replace function public.get_conversation_history(p_ws uuid, p_customer text, p_limit int default 20)
returns table (direction text, author text, content text, created_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select * from (select m.direction, m.author, m.text, m.created_at from messages m join conversations c on c.id = m.conversation_id
    where c.workspace_id = p_ws and c.lead_id = p_customer order by m.created_at desc limit least(greatest(p_limit, 1), 100)) h order by created_at
$$;
create or replace function public.get_customer_purchases(p_ws uuid, p_customer text)
returns table (order_id text, title text, agreed_amount integer, paid_at timestamptz, order_state text, items jsonb)
language sql stable security invoker set search_path = public as $$
  select g.order_id, o.product_name, g.agreed_amount, g.paid_at, g.order_state,
    coalesce((select jsonb_agg(jsonb_build_object('name', i.name, 'kind', i.kind, 'price', i.agreed_price_cents)) from order_items i
      where i.workspace_id = o.workspace_id and i.order_id = o.id), '[]'::jsonb)
  from gabi_orders g join orders o on o.workspace_id = g.workspace_id and o.id = g.order_id
  where g.workspace_id = p_ws and g.customer_id = p_customer and o.status in ('pago','reembolsado','estorno') order by g.paid_at desc
$$;
create or replace function public.get_pending_orders(p_ws uuid, p_customer text)
returns table (order_id text, title text, agreed_amount integer, created_at timestamptz, pix_copy_paste text)
language sql stable security invoker set search_path = public as $$
  select o.id, o.product_name, o.amount_cents + coalesce(o.bump_cents, 0), o.created_at, o.pix_code
  from orders o where o.workspace_id = p_ws and o.lead_id = p_customer and o.status = 'pendente' order by o.created_at desc
$$;
revoke execute on function public.get_customer_memory(uuid,text), public.save_customer_memory(uuid,text,jsonb), public.get_customer_preferences(uuid,text),
  public.get_conversation_history(uuid,text,int), public.get_customer_purchases(uuid,text), public.get_pending_orders(uuid,text) from public, anon;
grant execute on function public.get_customer_memory(uuid,text), public.save_customer_memory(uuid,text,jsonb), public.get_customer_preferences(uuid,text),
  public.get_conversation_history(uuid,text,int), public.get_customer_purchases(uuid,text), public.get_pending_orders(uuid,text) to authenticated, service_role;
revoke all on public.gabi_orders, public.customers from anon;

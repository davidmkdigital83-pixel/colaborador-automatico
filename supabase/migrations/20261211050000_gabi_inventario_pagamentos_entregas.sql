-- Gabi AI — inventário de conteúdos, itens de pedido, pagamentos, entregas, memória e registro da IA.
-- Reutiliza: leads (clientes), conversations/messages (histórico), orders (pedidos), agents.ai (configuração).

-- ---------- Inventário (FOTO, VÍDEO, PACK)
create table if not exists public.contents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  agent_id text,
  kind text not null check (kind in ('PHOTO','VIDEO','PACK')),
  name text not null check (length(name) between 1 and 120),
  description text check (length(description) <= 1000),
  storage_path text,               -- arquivo no bucket privado "conteudo" (vazio para PACK)
  mime text,
  price_cents integer not null check (price_cents >= 100),
  min_price_cents integer not null check (min_price_cents >= 100),
  status text not null default 'ativo' check (status in ('ativo','pausado','arquivado')),
  available boolean not null default true,
  is_preview boolean not null default false, -- prévia grátis autorizada (pode ser enviada antes do pagamento)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint contents_min_le_price check (min_price_cents <= price_cents),
  constraint contents_file_required check (kind = 'PACK' or storage_path is not null)
);
create index if not exists contents_ws_kind on public.contents (workspace_id, kind, status, available);
create index if not exists contents_ws_agent on public.contents (workspace_id, agent_id);
create index if not exists contents_ws_price on public.contents (workspace_id, price_cents);

create table if not exists public.content_pack_items (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  pack_id uuid not null references public.contents(id) on delete cascade,
  item_id uuid not null references public.contents(id) on delete restrict,
  position integer not null default 0,
  primary key (pack_id, item_id),
  constraint pack_not_self check (pack_id <> item_id)
);
create index if not exists cpi_item on public.content_pack_items (item_id);

-- ---------- Itens do pedido (preço acordado por item)
create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  order_id text not null,
  content_id uuid references public.contents(id) on delete set null,
  product_id text,
  kind text not null,
  name text not null,
  list_price_cents integer not null check (list_price_cents >= 0),
  agreed_price_cents integer not null check (agreed_price_cents >= 0),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, order_id) references public.orders(workspace_id, id) on delete cascade
);
create index if not exists order_items_order on public.order_items (workspace_id, order_id);

-- ---------- Pagamentos (cada cobrança e cada aviso do Mercado Pago)
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  order_id text not null,
  provider text not null default 'mercadopago',
  mp_payment_id text not null,
  amount_cents integer not null,
  status text not null,             -- pending, approved, rejected, cancelled, expired, refunded, charged_back, divergente
  status_detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, mp_payment_id),
  foreign key (workspace_id, order_id) references public.orders(workspace_id, id) on delete cascade
);
create index if not exists payments_order on public.payments (workspace_id, order_id);

-- ---------- Entregas (um registro por arquivo; nunca entrega duas vezes)
create table if not exists public.deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  order_id text not null,
  lead_id text not null,
  content_id uuid not null references public.contents(id) on delete restrict,
  status text not null default 'pendente' check (status in ('pendente','enviando','enviado','falhou')),
  attempts integer not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, order_id, content_id),
  foreign key (workspace_id, order_id) references public.orders(workspace_id, id) on delete cascade
);
create index if not exists deliveries_status on public.deliveries (status, attempts, updated_at);

-- ---------- Memória individual do cliente
create table if not exists public.customer_memory (
  workspace_id uuid not null,
  lead_id text not null,
  key text not null check (length(key) between 1 and 40),
  value text not null check (length(value) <= 300),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, lead_id, key),
  foreign key (workspace_id, lead_id) references public.leads(workspace_id, id) on delete cascade
);

-- ---------- Registro das decisões da IA e das validações do sistema
create table if not exists public.agent_logs (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id text,
  agent_id text,
  action text not null,
  ok boolean not null default true,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists agent_logs_ws on public.agent_logs (workspace_id, created_at desc);
create index if not exists agent_logs_lead on public.agent_logs (workspace_id, lead_id, created_at desc);

-- ---------- Segurança (RLS): cada conta só vê o que é dela; escritas financeiras só pelo servidor
alter table public.contents enable row level security;
alter table public.content_pack_items enable row level security;
alter table public.order_items enable row level security;
alter table public.payments enable row level security;
alter table public.deliveries enable row level security;
alter table public.customer_memory enable row level security;
alter table public.agent_logs enable row level security;

create policy "contents: dono gerencia" on public.contents for all to authenticated
  using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());
create policy "pack_items: dono gerencia" on public.content_pack_items for all to authenticated
  using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());
create policy "order_items: dono lê" on public.order_items for select to authenticated using (workspace_id = public.my_workspace());
create policy "payments: dono lê" on public.payments for select to authenticated using (workspace_id = public.my_workspace());
create policy "deliveries: dono lê" on public.deliveries for select to authenticated using (workspace_id = public.my_workspace());
create policy "memory: dono lê" on public.customer_memory for select to authenticated using (workspace_id = public.my_workspace());
create policy "memory: dono apaga" on public.customer_memory for delete to authenticated using (workspace_id = public.my_workspace());
create policy "agent_logs: dono lê" on public.agent_logs for select to authenticated using (workspace_id = public.my_workspace());

-- ---------- Armazenamento privado do conteúdo pago (pasta = id da conta)
insert into storage.buckets (id, name, public, file_size_limit)
values ('conteudo', 'conteudo', false, 104857600)
on conflict (id) do update set public = false;

create policy "conteudo: dono envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'conteudo' and (storage.foldername(name))[1] = public.my_workspace()::text);
create policy "conteudo: dono vê" on storage.objects for select to authenticated
  using (bucket_id = 'conteudo' and (storage.foldername(name))[1] = public.my_workspace()::text);
create policy "conteudo: dono apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'conteudo' and (storage.foldername(name))[1] = public.my_workspace()::text);

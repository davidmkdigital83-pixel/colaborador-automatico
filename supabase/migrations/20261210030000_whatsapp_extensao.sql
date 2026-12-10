-- WhatsApp direto (extensão do Chrome): fila de saída buscada pela extensão
create table if not exists public.wa_outbox (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  bot_id uuid not null references public.bots(id) on delete cascade,
  chat_id text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pendente',
  error text,
  created_at timestamptz default now(),
  sent_at timestamptz
);
create index if not exists wa_outbox_bot_status on public.wa_outbox (bot_id, status, id);
alter table public.wa_outbox enable row level security;
alter table public.bots add column if not exists last_seen timestamptz;

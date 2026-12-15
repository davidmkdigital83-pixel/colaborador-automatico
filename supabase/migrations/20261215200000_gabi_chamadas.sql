-- Gabi: chamadas de vídeo pagas com horário marcado. Só acrescenta (extensão + tabela + políticas).
-- A IA só agenda e cobra; quem faz a chamada é a pessoa real, pelo link enviado na hora.
create extension if not exists btree_gist;

create table if not exists public.video_calls (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  agent_id text not null,
  lead_id text not null,
  order_id text,
  duration_min int not null check (duration_min between 5 and 180),
  price_cents int not null check (price_cents > 0),
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  status text not null default 'aguardando_pagamento'
    check (status in ('aguardando_pagamento','confirmada','realizada','cancelada','expirada')),
  hold_until timestamptz,                -- reserva do horário enquanto o Pix não é pago
  link text,                             -- sala de vídeo da chamada
  confirmed_at timestamptz,
  reminder_sent_at timestamptz,          -- aviso "daqui a pouco"
  link_sent_at timestamptz,              -- link enviado ao cliente
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- dois horários do mesmo agente nunca se sobrepõem (reserva aguardando pagamento também segura o horário)
  constraint video_calls_sem_sobreposicao exclude using gist (
    agent_id with =, tstzrange(starts_at, ends_at, '[)') with &&
  ) where (status in ('aguardando_pagamento','confirmada'))
);
create index if not exists video_calls_ws on public.video_calls (workspace_id, status, starts_at);
create index if not exists video_calls_lead on public.video_calls (workspace_id, lead_id, starts_at desc);
create index if not exists video_calls_order on public.video_calls (order_id);

alter table public.video_calls enable row level security;
drop policy if exists "chamadas: dono" on public.video_calls;
create policy "chamadas: dono" on public.video_calls for all to authenticated
  using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());

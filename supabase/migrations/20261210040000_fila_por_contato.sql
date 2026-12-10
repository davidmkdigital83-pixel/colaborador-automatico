-- Atendimento simultâneo: fila de mensagens e trava por contato
create table if not exists public.lead_inbox (id bigint generated always as identity primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade, lead_id text not null, text text, done boolean not null default false, created_at timestamptz default now());
create index if not exists lead_inbox_pending on public.lead_inbox (workspace_id, lead_id, done, id);
alter table public.lead_inbox enable row level security;
create table if not exists public.lead_locks (workspace_id uuid not null references public.workspaces(id) on delete cascade, lead_id text not null, until timestamptz not null, primary key (workspace_id, lead_id));
alter table public.lead_locks enable row level security;
create or replace function public.try_lead_lock(p_ws uuid, p_lead text, p_secs int default 120) returns boolean language plpgsql security definer set search_path = public as $$
declare ok boolean;
begin
  insert into lead_locks(workspace_id, lead_id, until) values (p_ws, p_lead, now() + make_interval(secs => p_secs))
  on conflict (workspace_id, lead_id) do update set until = excluded.until where lead_locks.until < now()
  returning true into ok;
  return coalesce(ok, false);
end $$;
revoke execute on function public.try_lead_lock(uuid, text, int) from public, anon, authenticated;

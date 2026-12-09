-- ===== Colaborador Automático — esquema inicial =====
-- Aplicado no projeto Supabase "colaborador-automatico" (ovpajpdifewkyiwzdyct, sa-east-1)
create extension if not exists pgcrypto;

-- Perfis (1:1 com auth.users)
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text, email text, phone text, lang text default 'pt', doc text,
  two_fa boolean default false,
  created_at timestamptz default now(), updated_at timestamptz default now()
);

-- Workspace = conta do cliente na plataforma. state = estado completo do painel
create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null unique references auth.users(id) on delete cascade,
  name text not null default 'Minha conta',
  billing_model text not null default 'nosso' check (billing_model in ('nosso','proprio')),
  card_enabled boolean default false,
  pix_key text, gateway text,
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz default now(), updated_at timestamptz default now()
);

-- Workspace do usuário logado (usado pelas políticas RLS)
create or replace function public.my_workspace() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.workspaces where owner_id = auth.uid()
$$;

-- Tabelas espelho (normalizadas): preenchidas pelo painel; usadas por relatórios, API e o motor dos bots (Fase 1)
create table public.accounts (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  platform text, label text, phone text, status text, created_at timestamptz default now(), primary key (workspace_id,id));
create table public.destinations (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  name text, platform text, members int default 0, account_id text, status text, primary key (workspace_id,id));
create table public.agents (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  name text, username text, platform text, mode text check (mode in ('roteiro','ia')), status text, account_id text,
  flow jsonb default '{}'::jsonb, ai jsonb default '{}'::jsonb, affiliate jsonb default '{}'::jsonb,
  created_at timestamptz default now(), updated_at timestamptz default now(), primary key (workspace_id,id));
create table public.products (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  agent_id text, kind text check (kind in ('plan','pack')), name text, period text, custom_days int, price_cents int not null default 0,
  destination_id text, description text, status text, expiry jsonb, files jsonb, primary key (workspace_id,id));
create table public.leads (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  agent_id text, name text, source text, link_id text, saw_offer boolean, started_at timestamptz, primary key (workspace_id,id));
create table public.orders (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  lead_id text, agent_id text, kind text, product_id text, product_name text, amount_cents int, bump_cents int default 0,
  fee_cents int default 0, status text, via text, source text, link_id text, recovered boolean default false,
  created_at timestamptz, primary key (workspace_id,id));
create table public.posts (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  title text, kind text, text text, destinations jsonb, scheduled_at timestamptz, recurrence jsonb, auto_delete_hours int, status text,
  primary key (workspace_id,id));
create table public.mailings (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  name text, mode text, agent_id text, segment text, text text, status text, scheduled_at timestamptz,
  recipients int, delivered int, clicks int, sales int, revenue_cents int, primary key (workspace_id,id));
create table public.tracking_links (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  name text, agent_id text, source text, code text, campaign text, spend_cents int, created_at timestamptz, primary key (workspace_id,id));
create table public.chatters (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  email text, commission int, earns_on text, duration text, bots jsonb, status text, primary key (workspace_id,id));
create table public.media (workspace_id uuid not null references public.workspaces(id) on delete cascade, id text not null,
  name text, type text, size_bytes bigint, url text, folder_id text, created_at timestamptz, primary key (workspace_id,id));

create index on public.orders (workspace_id, created_at desc);
create index on public.leads (workspace_id, started_at desc);
create index on public.products (workspace_id, agent_id);

-- RLS: cada usuário só enxerga o próprio perfil e o próprio workspace
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
create policy "perfil proprio" on public.profiles for all using (id = auth.uid()) with check (id = auth.uid());
create policy "workspace proprio" on public.workspaces for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());

do $$ declare t text; begin
  foreach t in array array['accounts','destinations','agents','products','leads','orders','posts','mailings','tracking_links','chatters','media'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "dados do workspace" on public.%I for all using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace())', t);
  end loop;
end $$;

-- Ao criar usuário: cria perfil e workspace
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name, email) values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(new.email,'@',1)), new.email);
  insert into public.workspaces (owner_id, name) values (new.id, coalesce(new.raw_user_meta_data->>'name', 'Minha conta'));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- MVP: confirma o e-mail automaticamente (trocar por confirmação real antes de vender)
create or replace function public.auto_confirm_email() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.email_confirmed_at is null then new.email_confirmed_at := now(); end if;
  return new;
end $$;
create trigger auto_confirm before insert on auth.users for each row execute function public.auto_confirm_email();

-- Storage da galeria: cada usuário grava só na própria pasta (<user_id>/arquivo)
insert into storage.buckets (id, name, public, file_size_limit) values ('galeria','galeria', true, 52428800) on conflict do nothing;
create policy "galeria: dono envia" on storage.objects for insert to authenticated with check (bucket_id='galeria' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "galeria: dono atualiza" on storage.objects for update to authenticated using (bucket_id='galeria' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "galeria: dono apaga" on storage.objects for delete to authenticated using (bucket_id='galeria' and (storage.foldername(name))[1] = auth.uid()::text);

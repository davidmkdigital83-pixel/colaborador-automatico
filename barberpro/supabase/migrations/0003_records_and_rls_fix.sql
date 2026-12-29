-- BarberPro — migration 0003
-- 1) Corrige o RLS: o Supabase coloca o app_metadata ANINHADO no JWT
--    ({"app_metadata": {"establishment_id": "..."}}), não no topo.
--    As políticas da 0001 liam `auth.jwt() ->> 'establishment_id'`, que é
--    sempre nulo — ou seja, bloqueavam tudo. Aqui elas passam a ler
--    `auth.jwt() -> 'app_metadata' ->> 'establishment_id'`.
-- 2) Cria `records`: o armazenamento do painel. Cada linha é um item de
--    uma coleção (services, clients, appointments, ...) de uma barbearia,
--    com os dados em jsonb. Assim cada tela do painel grava exatamente o
--    que mostra (cor, categoria, horários, permissões, comandas, vales...),
--    sem uma migration nova a cada campo.
-- 3) Acrescenta descrição e configurações (horários, pagamentos,
--    Instagram) ao establishment, usadas na página pública.

create or replace function public.current_establishment_id()
returns uuid
language sql
stable
as $$
  select nullif(auth.jwt() -> 'app_metadata' ->> 'establishment_id', '')::uuid
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'services', 'professionals', 'clients', 'appointments', 'products',
    'packages', 'loyalty_points', 'financial_transactions', 'stock_items', 'reviews'
  ]
  loop
    execute format('drop policy if exists "establishment_isolation" on public.%I', t);
    execute format(
      'create policy "establishment_isolation" on public.%I for all to authenticated '
      || 'using (establishment_id = public.current_establishment_id()) '
      || 'with check (establishment_id = public.current_establishment_id())',
      t
    );
  end loop;
end $$;

drop policy if exists "establishment_isolation" on public.establishments;
create policy "owner_reads_own_establishment" on public.establishments
  for select to authenticated
  using (id = public.current_establishment_id());
create policy "owner_updates_own_establishment" on public.establishments
  for update to authenticated
  using (id = public.current_establishment_id())
  with check (id = public.current_establishment_id());
-- Criação e exclusão de establishment: só pelo servidor (service role).

alter table public.establishments
  add column if not exists description text,
  add column if not exists settings jsonb not null default '{}'::jsonb;

-- ============================================================
-- records — dados do painel, por barbearia e por coleção
-- ============================================================
create table if not exists public.records (
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  collection text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (establishment_id, collection, id),
  constraint records_collection_check check (collection ~ '^[a-z_][a-z0-9_-]{0,40}$')
);

create index if not exists idx_records_collection
  on public.records (establishment_id, collection);
-- Busca dos agendamentos de um cliente logado pelo e-mail (Meus agendamentos).
create index if not exists idx_records_client_email
  on public.records ((lower(data ->> 'email')))
  where collection = 'clients';

alter table public.records enable row level security;

create policy "establishment_isolation" on public.records
  for all to authenticated
  using (establishment_id = public.current_establishment_id())
  with check (establishment_id = public.current_establishment_id());
-- Páginas públicas (busca, página da barbearia, agendamento do cliente)
-- leem e gravam pelas rotas /api/public/*, no servidor, com a service
-- role — nunca direto do navegador.

create or replace function public.touch_records_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trg_records_updated_at on public.records;
create trigger trg_records_updated_at
  before update on public.records
  for each row execute function public.touch_records_updated_at();

-- payment_transactions.appointment_id apontava para appointments(id)
-- (uuid); os agendamentos agora vivem em `records` com id texto.
alter table public.payment_transactions
  drop constraint if exists payment_transactions_appointment_id_fkey;
alter table public.payment_transactions
  alter column appointment_id type text using appointment_id::text;

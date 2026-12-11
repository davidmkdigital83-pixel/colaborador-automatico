-- BarberPro — migration 0001_init
-- Tabelas base do sistema de gestão para barbearias.
-- Multi-tenant por establishment_id. Rode no SQL Editor do Supabase
-- ou com `supabase db push`.

-- Habilita a extensão de UUIDs (gen_random_uuid)
create extension if not exists pgcrypto;

-- ============================================================
-- establishments — a barbearia em si
-- ============================================================
create table if not exists public.establishments (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null default gen_random_uuid(),
  name text not null,
  slug text unique,
  phone text,
  email text,
  address text,
  city text,
  state text,
  cep text,
  segments text[] not null default '{}',
  plan text not null default 'solo',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- services — serviços oferecidos (corte, barba, etc.)
-- ============================================================
create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  description text not null,
  price numeric(10, 2) not null default 0,
  duration_minutes integer not null default 30,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- professionals — barbeiros da equipe
-- ============================================================
create table if not exists public.professionals (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null,
  specialty text,
  phone text,
  commission_rate numeric(5, 2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- clients — clientes da barbearia
-- ============================================================
create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null,
  phone text,
  email text,
  birth_date date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- appointments — agendamentos
-- ============================================================
create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  client_id uuid references public.clients (id) on delete set null,
  professional_id uuid references public.professionals (id) on delete set null,
  service_id uuid references public.services (id) on delete set null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'scheduled',
  price numeric(10, 2) not null default 0,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointments_status_check check (status in ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show'))
);

-- ============================================================
-- products — produtos à venda (pomada, óleo, etc.)
-- ============================================================
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null,
  description text,
  price numeric(10, 2) not null default 0,
  cost numeric(10, 2) not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- packages — pacotes de serviços (ex.: 4 cortes por mês)
-- ============================================================
create table if not exists public.packages (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  name text not null,
  description text,
  price numeric(10, 2) not null default 0,
  service_id uuid references public.services (id) on delete set null,
  total_sessions integer not null default 1,
  validity_days integer,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- loyalty_points — pontos de fidelidade por cliente
-- ============================================================
create table if not exists public.loyalty_points (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  client_id uuid not null references public.clients (id) on delete cascade,
  points integer not null default 0,
  source text not null default 'appointment',
  appointment_id uuid references public.appointments (id) on delete set null,
  created_at timestamptz not null default now()
);

-- ============================================================
-- financial_transactions — entradas e saídas
-- ============================================================
create table if not exists public.financial_transactions (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  type text not null,
  amount numeric(10, 2) not null,
  description text,
  category text,
  professional_id uuid references public.professionals (id) on delete set null,
  appointment_id uuid references public.appointments (id) on delete set null,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint financial_transactions_type_check check (type in ('income', 'expense'))
);

-- ============================================================
-- stock_items — itens de estoque
-- ============================================================
create table if not exists public.stock_items (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  product_id uuid references public.products (id) on delete set null,
  name text not null,
  quantity integer not null default 0,
  min_quantity integer not null default 0,
  unit text not null default 'un',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============================================================
-- reviews — avaliações dos clientes
-- ============================================================
create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  establishment_id uuid not null references public.establishments (id) on delete cascade,
  client_id uuid references public.clients (id) on delete set null,
  professional_id uuid references public.professionals (id) on delete set null,
  appointment_id uuid references public.appointments (id) on delete set null,
  rating integer not null,
  comment text,
  created_at timestamptz not null default now(),
  constraint reviews_rating_check check (rating between 1 and 5)
);

-- ============================================================
-- Índices em establishment_id (consultas por barbearia)
-- ============================================================
create index if not exists idx_services_establishment_id on public.services (establishment_id);
create index if not exists idx_professionals_establishment_id on public.professionals (establishment_id);
create index if not exists idx_clients_establishment_id on public.clients (establishment_id);
create index if not exists idx_appointments_establishment_id on public.appointments (establishment_id);
create index if not exists idx_appointments_starts_at on public.appointments (establishment_id, starts_at);
create index if not exists idx_products_establishment_id on public.products (establishment_id);
create index if not exists idx_packages_establishment_id on public.packages (establishment_id);
create index if not exists idx_loyalty_points_establishment_id on public.loyalty_points (establishment_id);
create index if not exists idx_loyalty_points_client_id on public.loyalty_points (client_id);
create index if not exists idx_financial_transactions_establishment_id on public.financial_transactions (establishment_id);
create index if not exists idx_stock_items_establishment_id on public.stock_items (establishment_id);
create index if not exists idx_reviews_establishment_id on public.reviews (establishment_id);

-- ============================================================
-- Row Level Security (RLS)
-- Cada barbearia só enxerga os próprios dados. O JWT do usuário
-- autenticado deve carregar a claim `establishment_id`.
-- ============================================================
alter table public.establishments enable row level security;
alter table public.services enable row level security;
alter table public.professionals enable row level security;
alter table public.clients enable row level security;
alter table public.appointments enable row level security;
alter table public.products enable row level security;
alter table public.packages enable row level security;
alter table public.loyalty_points enable row level security;
alter table public.financial_transactions enable row level security;
alter table public.stock_items enable row level security;
alter table public.reviews enable row level security;

-- Política padrão: acesso apenas ao establishment_id do JWT.
-- Para `establishments`, a linha é a própria barbearia (id = claim).
create policy "establishment_isolation" on public.establishments
  for all using (id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.services
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.professionals
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.clients
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.appointments
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.products
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.packages
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.loyalty_points
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.financial_transactions
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.stock_items
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

create policy "establishment_isolation" on public.reviews
  for all using (establishment_id::text = (auth.jwt() ->> 'establishment_id'));

-- ============================================================
-- DEMO (somente desenvolvimento): política permissiva.
-- Descomente as linhas abaixo APENAS em ambiente de demo local,
-- NUNCA em produção — ela libera acesso total sem autenticação.
-- ============================================================
-- create policy "demo_allow_all" on public.establishments for all using (true) with check (true);
-- create policy "demo_allow_all" on public.services for all using (true) with check (true);
-- create policy "demo_allow_all" on public.professionals for all using (true) with check (true);
-- create policy "demo_allow_all" on public.clients for all using (true) with check (true);
-- create policy "demo_allow_all" on public.appointments for all using (true) with check (true);
-- create policy "demo_allow_all" on public.products for all using (true) with check (true);
-- create policy "demo_allow_all" on public.packages for all using (true) with check (true);
-- create policy "demo_allow_all" on public.loyalty_points for all using (true) with check (true);
-- create policy "demo_allow_all" on public.financial_transactions for all using (true) with check (true);
-- create policy "demo_allow_all" on public.stock_items for all using (true) with check (true);
-- create policy "demo_allow_all" on public.reviews for all using (true) with check (true);

-- Gabi AI — Fase 4: Content Engine. Somente acréscimos: nada é apagado nem renomeado.

-- ---------- Conteúdos: preço promocional autorizado, duração e tamanho
alter table public.contents add column if not exists promo_price_cents integer;
alter table public.contents add column if not exists promo_until timestamptz;
alter table public.contents add column if not exists duration_seconds integer check (duration_seconds is null or duration_seconds between 1 and 86400);
alter table public.contents add column if not exists size_bytes bigint check (size_bytes is null or size_bytes >= 0);
do $$ begin
  alter table public.contents add constraint contents_promo_range
    check (promo_price_cents is null or (promo_price_cents >= min_price_cents and promo_price_cents < price_cents));
exception when duplicate_object then null; end $$;

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists contents_touch on public.contents;
create trigger contents_touch before update on public.contents for each row execute function public.touch_updated_at();

-- ---------- Packs: só fotos e vídeos do mesmo workspace dentro de um PACK
create or replace function public.pack_item_valido() returns trigger language plpgsql as $$
declare p record; i record;
begin
  select kind, workspace_id into p from public.contents where id = new.pack_id;
  select kind, workspace_id into i from public.contents where id = new.item_id;
  if p.kind is distinct from 'PACK' then raise exception 'o pack informado não é do tipo PACK' using errcode = 'check_violation'; end if;
  if i.kind not in ('PHOTO','VIDEO') then raise exception 'um pack só pode conter fotos e vídeos' using errcode = 'check_violation'; end if;
  if p.workspace_id <> new.workspace_id or i.workspace_id <> new.workspace_id then raise exception 'pack e arquivo precisam ser da mesma conta' using errcode = 'check_violation'; end if;
  return new;
end $$;
drop trigger if exists pack_item_check on public.content_pack_items;
create trigger pack_item_check before insert or update on public.content_pack_items for each row execute function public.pack_item_valido();

-- ---------- Prévias vinculadas a um conteúdo (arquivo próprio, diferente do completo)
create table if not exists public.content_previews (
  id uuid primary key default gen_random_uuid(),                 -- preview_id
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  content_id uuid not null references public.contents(id) on delete cascade,
  storage_path text not null unique,
  preview_type text not null check (preview_type in ('PHOTO','VIDEO')),
  mime text,
  status text not null default 'ativo' check (status in ('ativo','pausado')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists content_previews_content on public.content_previews (workspace_id, content_id, status);
alter table public.content_previews enable row level security;
drop policy if exists "previews: dono gerencia" on public.content_previews;
create policy "previews: dono gerencia" on public.content_previews for all to authenticated
  using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());
drop trigger if exists previews_touch on public.content_previews;
create trigger previews_touch before update on public.content_previews for each row execute function public.touch_updated_at();

-- trava: uma prévia nunca pode apontar para um arquivo vendido (nem o do próprio conteúdo nem o de outro)
create or replace function public.preview_nao_e_arquivo_pago() returns trigger language plpgsql as $$
begin
  if exists (select 1 from public.contents c where c.storage_path = new.storage_path and not c.is_preview) then
    raise exception 'a prévia não pode usar o arquivo completo de um conteúdo pago' using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.contents c where c.id = new.content_id and c.workspace_id = new.workspace_id) then
    raise exception 'conteúdo da prévia não pertence a esta conta' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists preview_check on public.content_previews;
create trigger preview_check before insert or update on public.content_previews for each row execute function public.preview_nao_e_arquivo_pago();

-- o contrário também: um conteúdo pago não pode reaproveitar o arquivo de uma prévia
create or replace function public.conteudo_nao_usa_previa() returns trigger language plpgsql as $$
begin
  if new.storage_path is not null and not new.is_preview and exists (select 1 from public.content_previews p where p.storage_path = new.storage_path) then
    raise exception 'este arquivo já está cadastrado como prévia' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists contents_path_check on public.contents;
create trigger contents_path_check before insert or update of storage_path, is_preview on public.contents for each row execute function public.conteudo_nao_usa_previa();

-- ---------- Registro de acessos a arquivos (prévia, entrega, painel, negado)
create table if not exists public.content_access_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  content_id uuid,
  preview_id uuid,
  lead_id text,
  order_id text,
  purpose text not null check (purpose in ('preview','delivery','admin','check')),
  ok boolean not null,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists content_access_ws on public.content_access_log (workspace_id, created_at desc);
create index if not exists content_access_content on public.content_access_log (workspace_id, content_id, created_at desc);
alter table public.content_access_log enable row level security;
drop policy if exists "acessos: dono lê" on public.content_access_log;
create policy "acessos: dono lê" on public.content_access_log for select to authenticated using (workspace_id = public.my_workspace());

-- ---------- Visão no formato da Gabi (não duplica dados)
create or replace view public.gabi_contents with (security_invoker = on) as
select c.id as content_id, c.workspace_id, c.agent_id, c.kind as content_type, c.name as title, c.description, c.storage_path,
  c.price_cents as original_price, c.min_price_cents as minimum_price,
  case when c.promo_price_cents is not null and (c.promo_until is null or c.promo_until > now()) then c.promo_price_cents end as promotional_price,
  case when c.status = 'arquivado' then 'archived' when c.status = 'pausado' then 'paused' when not c.available then 'unavailable' else 'available' end as availability_status,
  c.is_preview, c.duration_seconds, c.created_at, c.updated_at
from public.contents c;

-- Aquisições: cada item de pedido pago, com os arquivos que ele dá direito (pack expandido)
create or replace view public.content_acquisitions with (security_invoker = on) as
select o.workspace_id, o.lead_id as customer_id, o.id as order_id, oi.content_id as purchased_content_id,
  coalesce(pi.item_id, oi.content_id) as file_content_id, oi.agreed_price_cents, o.paid_at
from public.orders o
join public.order_items oi on oi.workspace_id = o.workspace_id and oi.order_id = o.id and oi.content_id is not null
left join public.content_pack_items pi on pi.pack_id = oi.content_id
where o.status = 'pago';

-- Existência real do arquivo no Storage (só o servidor chama)
create or replace function public.content_file_exists(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from storage.objects where bucket_id = 'conteudo' and name = p_path)
$$;
revoke all on function public.content_file_exists(text) from public, anon, authenticated;
grant execute on function public.content_file_exists(text) to service_role;

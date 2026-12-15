-- Gabi: agenda de lançamentos com teaser (relacionamento com quem já comprou). Só acrescenta tabelas.
create table if not exists public.content_launches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  agent_id text,
  title text not null check (char_length(title) between 3 and 80),
  teaser text not null check (char_length(teaser) between 10 and 500),   -- a "historinha" da próxima cena (sugestiva, nunca explícita)
  release_at timestamptz not null,
  status text not null default 'agendado' check (status in ('agendado','lancado','cancelado')),
  content_ids text[] not null default '{}',                              -- conteúdos (c:<id>) ligados no lançamento
  created_at timestamptz not null default now(),
  released_at timestamptz
);
create index if not exists content_launches_ws on public.content_launches (workspace_id, status, release_at);

-- trava de conteúdo: nada de parentesco nem de qualquer termo que remeta a menor de idade
create or replace function public.launch_text_guard() returns trigger language plpgsql as $$
declare txt text := lower(coalesce(new.title,'') || ' ' || coalesce(new.teaser,''));
begin
  if txt ~ '\m(pai|papai|m[aã]e|mam[aã]e|padrasto|madrasta|irm[aã]o?s?|irm[aã]zinh[ao]s?|ti[oa]s?|titi[oa]|prim[oa]s?|sobrinh[oa]s?|av[oóô]s?|vov[oóô]|cunhad[oa]s?|sogr[oa]s?|entead[oa]s?|filh[oa]s?|genro|nora|fam[ií]lia|parentes?|incesto|tioz[aã]o|tiazinha|paiz[aã]o|m[aã]ezona|vov[oô]zinh[ao]|step\w*|daddy|mommy)\M' then
    raise exception 'teaser_proibido: parentesco não pode aparecer em lançamento' using errcode = 'check_violation';
  end if;
  if txt ~ '\m(novinh[ao]s?|ninfet[ao]s?|colegial|escolar|escola|menor(es)?|adolescentes?|crian[cç]as?|infantil|teen|lolita|1[0-7]\s*anos)\M' then
    raise exception 'teaser_proibido: termo que remete a menor de idade' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists content_launches_guard on public.content_launches;
create trigger content_launches_guard before insert or update on public.content_launches for each row execute function public.launch_text_guard();

create table if not exists public.launch_reservations (
  launch_id uuid not null references public.content_launches(id) on delete cascade,
  workspace_id uuid not null,
  lead_id text not null,
  created_at timestamptz not null default now(),
  primary key (launch_id, lead_id)
);
create table if not exists public.launch_notices (
  launch_id uuid not null references public.content_launches(id) on delete cascade,
  workspace_id uuid not null,
  lead_id text not null,
  kind text not null check (kind in ('teaser','lancamento')),
  sent_at timestamptz not null default now(),
  primary key (launch_id, lead_id, kind)
);
create index if not exists launch_notices_lead on public.launch_notices (workspace_id, lead_id, sent_at desc);

alter table public.content_launches enable row level security;
alter table public.launch_reservations enable row level security;
alter table public.launch_notices enable row level security;
drop policy if exists "launches: dono" on public.content_launches;
create policy "launches: dono" on public.content_launches for all to authenticated using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace());
drop policy if exists "reservas: dono lê" on public.launch_reservations;
create policy "reservas: dono lê" on public.launch_reservations for select to authenticated using (workspace_id = public.my_workspace());
drop policy if exists "avisos: dono lê" on public.launch_notices;
create policy "avisos: dono lê" on public.launch_notices for select to authenticated using (workspace_id = public.my_workspace());

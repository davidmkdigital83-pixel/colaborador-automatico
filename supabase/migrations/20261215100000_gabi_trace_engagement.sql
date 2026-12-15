-- Nota de interesse no registro de cada interação (só acrescenta colunas)
alter table public.interaction_traces add column if not exists intent_score int;
alter table public.interaction_traces add column if not exists phase text;
alter table public.interaction_traces add column if not exists model text;

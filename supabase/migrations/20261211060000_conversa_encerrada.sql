-- Permite o estado "encerrado" (IA parou de responder: enrolação após o Pix, limite de mensagens ou menor de idade)
alter table public.conversations drop constraint conversations_handler_check;
alter table public.conversations add constraint conversations_handler_check check (handler = any (array['bot','ia','humano','ninguem','encerrado']));

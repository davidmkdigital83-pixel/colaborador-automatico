-- Funções internas não podem ser chamadas pela API pública
revoke execute on function public.auto_confirm_email() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.my_workspace() from public, anon;
-- my_workspace continua disponível para usuários logados (as políticas RLS dependem dela)
grant execute on function public.my_workspace() to authenticated;

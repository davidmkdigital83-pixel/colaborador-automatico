-- Políticas RLS valem só para usuários logados: visitante sem login recebe lista vazia em vez de erro
drop policy "perfil proprio" on public.profiles;
drop policy "workspace proprio" on public.workspaces;
create policy "perfil proprio" on public.profiles for all to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy "workspace proprio" on public.workspaces for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
do $$ declare t text; begin
  foreach t in array array['accounts','destinations','agents','products','leads','orders','posts','mailings','tracking_links','chatters','media'] loop
    execute format('drop policy "dados do workspace" on public.%I', t);
    execute format('create policy "dados do workspace" on public.%I for all to authenticated using (workspace_id = public.my_workspace()) with check (workspace_id = public.my_workspace())', t);
  end loop;
end $$;

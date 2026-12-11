-- Fase 7: pagamento revertido também cancela o que estava na fila da extensão e ainda não tinha sido pego.
create or replace function public.deliveries_on_order_status() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is not distinct from old.status then return new; end if;
  if new.status = 'pago' then
    insert into public.deliveries (workspace_id, order_id, lead_id, content_id, state, idempotency_key)
    select distinct new.workspace_id, new.id, new.lead_id, c.id, 'QUEUED', new.workspace_id::text || ':' || new.id || ':' || c.id::text
    from public.order_items oi
    left join public.content_pack_items pi on pi.pack_id = oi.content_id
    join public.contents c on c.id = coalesce(pi.item_id, oi.content_id) and c.workspace_id = new.workspace_id and c.kind in ('PHOTO','VIDEO')
    where oi.workspace_id = new.workspace_id and oi.order_id = new.id and oi.content_id is not null and new.lead_id is not null
    on conflict do nothing;
  elsif old.status = 'pago' and new.status in ('reembolsado','estorno','divergente','cancelado') then
    update public.wa_outbox w set status = 'cancelado', error = 'pagamento_revertido'
    from public.deliveries d
    where d.workspace_id = new.workspace_id and d.order_id = new.id and d.state = 'ACCEPTED'
      and w.workspace_id = d.workspace_id and w.status = 'pendente' and (w.payload->>'deliveryId') = d.id::text;
    update public.deliveries d set state = 'FAILED', failure_kind = 'permanent', last_error = 'pagamento_revertido'
    where d.workspace_id = new.workspace_id and d.order_id = new.id
      and (d.state in ('QUEUED','RETRYING')
        or (d.state = 'ACCEPTED' and exists (select 1 from public.wa_outbox w where w.workspace_id = d.workspace_id and (w.payload->>'deliveryId') = d.id::text and w.status = 'cancelado')));
  end if;
  return new;
end $$;

-- Fase 8: reserva atômica da oferta durante a geração do Pix (evita dois pedidos para a mesma oferta em pedidos simultâneos)
alter table public.offers add column if not exists charge_lock_until timestamptz;

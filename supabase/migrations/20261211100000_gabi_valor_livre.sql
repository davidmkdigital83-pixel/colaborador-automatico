-- Modo "valor livre": o cliente pode pagar acima do preço base; e existe a oferta-surpresa (conteúdos escolhidos pelo valor).
alter table public.offers drop constraint if exists offers_value_le_original;
alter table public.offers drop constraint if exists offers_offer_type_check;
alter table public.offers add constraint offers_offer_type_check
  check (offer_type in ('PHOTO','VIDEO','PACK','PRODUCT','BUNDLE','PROMO','UPSELL','ALTERNATIVE','SURPRISE'));

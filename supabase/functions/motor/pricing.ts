// Regras puras de preço (sem banco, sem rede) — testadas em tests/pricing.test.mjs.
export type PriceItem = { id: string; name?: string; price_cents: number; min_cents: number };
export type ChargeCheck =
  | { ok: true; amount: number; list: number; floor: number; adjusted: boolean; requested: number }
  | { ok: false; reason: "sem_itens" | "item_invalido"; list: number; floor: number };

/** Mínimo de um item: valor mínimo próprio (R$) > desconto máximo (%) > preço cheio. */
export function itemFloor(price: number, minReais?: number, maxDiscountPct = 0): number {
  if (minReais && minReais > 0) return Math.min(price, Math.round(minReais * 100));
  return Math.ceil(price * (1 - Math.max(0, Math.min(90, maxDiscountPct)) / 100));
}

/** Valida a cobrança que a IA quer gerar. Nunca abaixo da soma dos mínimos, nunca acima do preço cheio. */
export function validateCharge(items: PriceItem[], requestedCents: number): ChargeCheck {
  if (!items.length) return { ok: false, reason: "sem_itens", list: 0, floor: 0 };
  if (items.some((i) => !(i.price_cents > 0) || !(i.min_cents > 0) || i.min_cents > i.price_cents)) {
    return { ok: false, reason: "item_invalido", list: 0, floor: 0 };
  }
  const list = items.reduce((t, i) => t + i.price_cents, 0);
  const floor = items.reduce((t, i) => t + i.min_cents, 0);
  const req = Math.round(Number(requestedCents) || 0);
  const base = req > 0 ? req : list;
  const amount = Math.min(list, Math.max(floor, base));
  return { ok: true, amount, list, floor, adjusted: amount !== base, requested: req };
}

/** Divide o valor acordado entre os itens, proporcional ao preço (a soma bate exatamente). */
export function splitAgreed(items: PriceItem[], total: number): number[] {
  const list = items.reduce((t, i) => t + i.price_cents, 0) || 1;
  const parts = items.map((i) => Math.floor((total * i.price_cents) / list));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  for (let k = 0; rest > 0; k = (k + 1) % parts.length, rest--) parts[k]++;
  return parts;
}

/** O pagamento confirma exatamente o pedido? (id, referência e valor, tolerância de 1 centavo) */
export function paymentMatches(order: { id: string; payment_id?: string | null; amount_cents: number; bump_cents?: number | null },
  pay: { id: string | number; external_reference?: string; transaction_amount?: number; status?: string }) {
  const expected = order.amount_cents + (order.bump_cents || 0);
  const paid = Math.round(Number(pay.transaction_amount || 0) * 100);
  return pay.status === "approved" && String(pay.external_reference) === order.id &&
    String(order.payment_id || "") === String(pay.id) && Math.abs(paid - expected) <= 1;
}

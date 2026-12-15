// Escada de valor (valor livre): cada valor que o cliente diz compra alguma coisa, e o próximo degrau mostra
// o que um pouco mais compra. A Gabi nunca diz "não" nem "mínimo": mostra o degrau. Os degraus saem do catálogo.
//  • entrada: o item mais barato pelo piso escondido (padrão R$10)
//  • item pedido pelo preço dele
//  • combo de 2: soma com ~15% de vantagem · combo de 3: soma com ~25% de vantagem
//  • packs pelo preço do pack
// Cada degrau traz "vale" (soma dos preços) e "sai por" (preço do degrau): a âncora que faz subir parecer vantagem.
export type LItem = { id: string; kind: string; name: string; price_cents: number; min_cents: number };
export type Tier = { price_cents: number; worth_cents: number; items: LItem[] };

const up5 = (c: number) => Math.ceil(c / 500) * 500;
const sum = (xs: LItem[], k: "price_cents" | "min_cents") => xs.reduce((a, i) => a + i[k], 0);
const BUNDLE2 = 0.85, BUNDLE3 = 0.75;

function priced(items: LItem[], floorPerItem: number): Tier {
  const worth = sum(items, "price_cents");
  const factor = items.length >= 3 ? BUNDLE3 : items.length === 2 ? BUNDLE2 : 1;
  const floor = Math.max(sum(items, "min_cents"), floorPerItem * items.length);
  return { items, worth_cents: worth, price_cents: Math.max(items.length > 1 ? up5(worth * factor) : worth, floor) };
}

/** Degraus em ordem crescente. Com `must`, todo degrau contém esses itens (o que a pessoa pediu) e só acrescenta. */
export function buildLadder(pool: LItem[], floorPerItem: number, must: LItem[] = []): Tier[] {
  const singles = pool.filter((i) => i.kind === "PHOTO" || i.kind === "VIDEO");
  const packs = pool.filter((i) => i.kind === "PACK");
  const has = new Set(must.map((i) => i.id));
  const others = singles.filter((i) => !has.has(i.id)).sort((a, b) => b.price_cents - a.price_cents);
  const cands: Tier[] = [];
  if (must.length) {
    cands.push(priced(must, floorPerItem));
    for (const o of others) cands.push(priced([...must, o], floorPerItem));
    for (let i = 0; i < others.length; i++) for (let j = i + 1; j < others.length; j++) cands.push(priced([...must, others[i], others[j]], floorPerItem));
  } else {
    const cheapest = [...singles].sort((a, b) => a.price_cents - b.price_cents)[0];
    if (cheapest) cands.push({ items: [cheapest], worth_cents: cheapest.price_cents, price_cents: Math.max(cheapest.min_cents, floorPerItem) }); // entrada (piso escondido)
    for (const s of singles) cands.push(priced([s], floorPerItem));
    for (let i = 0; i < singles.length; i++) for (let j = i + 1; j < singles.length; j++) cands.push(priced([singles[i], singles[j]], floorPerItem));
    for (const p of packs) cands.push({ items: [p], worth_cents: p.price_cents, price_cents: p.price_cents });
  }
  // sobe de verdade: cada degrau custa mais E entrega mais (mais itens ou mais valor) que o anterior
  cands.sort((a, b) => a.price_cents - b.price_cents || b.worth_cents - a.worth_cents);
  const out: Tier[] = [];
  for (const c of cands) {
    const last = out[out.length - 1];
    if (!last) { out.push(c); continue; }
    if (c.price_cents >= last.price_cents + 500 && (c.items.length > last.items.length || c.worth_cents > last.worth_cents)) out.push(c);
    if (out.length >= 4) break;
  }
  return out;
}
/** O que esse valor compra: o degrau mais alto que cabe. */
export const stepFor = (ladder: Tier[], value: number) => [...ladder].reverse().find((t) => t.price_cents <= value) || null;
/** O próximo degrau acima desse valor que entrega mais itens. */
export const nextStep = (ladder: Tier[], value: number, itemsNow = 0) => ladder.find((t) => t.price_cents > value && t.items.length > itemsNow) || null;
export const brlc = (c: number) => "R$ " + (c / 100).toFixed(2).replace(".", ",");
export const describe = (t: Tier | null) => t && ({ item_ids: t.items.map((i) => i.id), includes: t.items.map((i) => i.name).join(" + "),
  price: brlc(t.price_cents), price_reais: t.price_cents / 100, worth: t.worth_cents > t.price_cents ? brlc(t.worth_cents) : undefined });

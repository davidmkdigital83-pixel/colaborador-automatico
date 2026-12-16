// Gabi AI — Fase 5: Sales Engine.
// Pricing (regras e cálculos) · Negotiation (situações e decisão) · Offer (registro com validade) · Upsell · Cross-sell
// · Recovery (retomada única e respeitosa) · Conversion (funil) · Memória comercial · Indicadores.
// Toda decisão de valor é do servidor; a IA só conversa sobre o resultado. Preços cadastrados nunca são alterados aqui.
import { sb, cancelJobs, schedule } from "./engine.ts";
import { ownedContent, packFiles, stripId } from "./catalog.ts";

export type SaleItem = { id: string; kind: string; name: string; description?: string | null; price_cents: number; min_cents: number; files?: number };
export type Rules = { bundlePct: number; offerHours: number; recovery: boolean; recoveryHours: number; recoveryText: string; payReminderHours: number; free: boolean; freeMin: number };
export function rulesOf(ai: any): Rules {
  const n = (v: any, d: number, lo: number, hi: number) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
  return {
    bundlePct: n(ai?.bundleDiscountPct, 0, 0, 30),           // desconto autorizado para combinações (0 = só soma)
    offerHours: n(ai?.offerHours, 24, 1, 168),               // validade de uma oferta
    recovery: ai?.recovery === true,                         // retomada desligada até o dono ligar
    recoveryHours: n(ai?.recoveryHours, 20, 1, 72),
    recoveryText: String(ai?.recoveryText || "").trim(),
    payReminderHours: n(ai?.payReminderHours, 2, 1, 23),
    free: ai?.priceMode === "livre",                         // valor livre: o cliente diz quanto paga (a partir do mínimo por item)
    freeMin: Math.round(n(ai?.freeMin, 10, 1, 1000) * 100),  // mínimo por item no valor livre (padrão R$ 10)
  };
}

// ============================================================ PRICING ENGINE
/** Preço vigente (já considera promoção autorizada, calculada no Content Engine). */
export const getProductPrice = (i: SaleItem) => i.price_cents;
/** Uso interno do servidor. Nunca enviar ao modelo nem ao cliente. */
export const getMinimumPrice = (i: SaleItem) => i.min_cents;
export function calculateDiscount(original: number, value: number) {
  const cents = Math.max(0, original - value);
  return { cents, pct: original ? Math.round((1000 * cents) / original) / 10 : 0 };
}
/** Combinação: soma dos preços vigentes com o desconto autorizado de combo; nunca abaixo da soma dos mínimos. */
export function calculateBundlePrice(items: SaleItem[], rules: Rules) {
  const list = items.reduce((s, i) => s + i.price_cents, 0);
  const floor = items.reduce((s, i) => s + i.min_cents, 0);
  const raw = Math.round((list * (100 - rules.bundlePct)) / 100 / 100) * 100;
  const price = Math.max(floor, Math.min(list, raw));
  return { list, floor, price, discount: calculateDiscount(list, price) };
}
export type Validation = { valid: boolean; reason?: string; list: number; floor: number; amount?: number };
/** Toda proposta passa por aqui. Acima do preço: cobra o preço (nunca mais). Abaixo do mínimo: recusa. */
export function validateOffer(items: SaleItem[], value: number, listOverride?: number): Validation {
  const list = listOverride ?? items.reduce((s, i) => s + i.price_cents, 0);
  const floor = items.reduce((s, i) => s + i.min_cents, 0);
  if (!items.length) return { valid: false, reason: "sem_itens", list, floor };
  if (!Number.isFinite(value) || value <= 0) return { valid: false, reason: "valor_invalido", list, floor };
  if (value < floor) return { valid: false, reason: "abaixo_do_minimo", list, floor };
  return { valid: true, list, floor, amount: Math.min(value, list) };
}
/** Contraproposta em degraus: começa perto do preço e só chega ao mínimo na última rodada. */
export function counterFor(list: number, floor: number, round: number) {
  const steps = [0.8, 0.55, 0.3, 0];
  const v = Math.round((floor + (list - floor) * steps[Math.min(Math.max(round, 1) - 1, steps.length - 1)]) / 100) * 100;
  return Math.min(list, Math.max(floor, v));
}

// ============================================================ CONVERSION ENGINE
export const STAGES = ["LEAD", "INTERESTED", "OFFER_PRESENTED", "NEGOTIATING", "OFFER_ACCEPTED", "ORDER_CREATED", "PAYMENT_PENDING", "PURCHASE_COMPLETED", "LOST"] as const;
/** ORDER_CREATED, PAYMENT_PENDING e PURCHASE_COMPLETED são definidos só pelo banco (gatilho do pedido); daqui nunca. */
export async function setStage(ws: string, leadId: string, stage: typeof STAGES[number], reason: string, offerId?: string | null) {
  if (["ORDER_CREATED", "PAYMENT_PENDING", "PURCHASE_COMPLETED"].includes(stage)) return;
  // não volta para trás enquanto houver pagamento pendente (só LOST explícito)
  const { data: cv } = await sb.from("conversations").select("sales_stage").eq("workspace_id", ws).eq("lead_id", leadId).maybeSingle();
  const cur = cv?.sales_stage || "LEAD";
  if (cur === "PAYMENT_PENDING" && stage !== "LOST" && stage !== "OFFER_PRESENTED") return;
  if (stage === "INTERESTED" && !["LEAD", "LOST", "PURCHASE_COMPLETED"].includes(cur)) return;
  await sb.rpc("set_sales_stage", { p_ws: ws, p_lead: leadId, p_stage: stage, p_reason: reason, p_offer: offerId || null, p_order: null });
}

// ============================================================ OFFER ENGINE + memória comercial
export type Offer = { id: string; lead_id: string; content_ids: string[]; items: any[]; offer_type: string; original_value: number; offered_value: number;
  customer_value: number | null; offer_status: string; expiration_date: string; order_id: string | null; rounds: number; created_at: string; recovery_sent_at: string | null };
const OPEN = ["PRESENTED", "NEGOTIATING", "ACCEPTED"];
export const keyOf = (ids: string[]) => [...new Set(ids.map(String))].sort().join("+");
const typeOf = (items: SaleItem[], forced?: string) => forced || (items.length > 1 ? "BUNDLE" : (["PHOTO", "VIDEO", "PACK"].includes(items[0].kind) ? items[0].kind : "PRODUCT"));

export async function event(ws: string, leadId: string, offerId: string | null, situation: string, decision: string, customer?: number | null, system?: number | null, detail: Record<string, unknown> = {}) {
  await sb.from("negotiation_events").insert({ workspace_id: ws, lead_id: leadId, offer_id: offerId, situation, decision, customer_value: customer ?? null, system_value: system ?? null, detail });
}
export async function openOffer(ws: string, leadId: string, ids?: string[]) {
  const { data } = await sb.from("offers").select("*").eq("workspace_id", ws).eq("lead_id", leadId).in("offer_status", OPEN)
    .gt("expiration_date", new Date().toISOString()).order("created_at", { ascending: false }).limit(10);
  const list = (data || []) as Offer[];
  return ids ? list.find((o) => keyOf(o.content_ids) === keyOf(ids)) || null : list[0] || null;
}
/** Registra (ou reaproveita) a oferta para este conjunto de itens. Ofertas abertas de outros itens ficam SUPERSEDED. */
export async function upsertOffer(ws: string, leadId: string, agentId: string | null, items: SaleItem[], original: number, offered: number, status: "PRESENTED" | "NEGOTIATING" | "ACCEPTED",
  rules: Rules, opts: { type?: string; customer?: number | null } = {}) {
  const ids = items.map((i) => i.id);
  const cur = await openOffer(ws, leadId, ids);
  const exp = new Date(Date.now() + rules.offerHours * 3_600_000).toISOString();
  if (cur && !cur.order_id) {
    // (no modo de preço fixo, quem chama já garante offered <= preço; no valor livre o valor pode passar do preço base)
    const { data } = await sb.from("offers").update({ offered_value: offered, offer_status: status, customer_value: opts.customer ?? cur.customer_value,
      rounds: cur.rounds + (opts.customer != null ? 1 : 0), expiration_date: exp }).eq("id", cur.id).select("*").single();
    return data as Offer;
  }
  await sb.from("offers").update({ offer_status: "SUPERSEDED" }).eq("workspace_id", ws).eq("lead_id", leadId).in("offer_status", ["PRESENTED", "NEGOTIATING"]).is("order_id", null);
  const { data, error } = await sb.from("offers").insert({ workspace_id: ws, lead_id: leadId, agent_id: agentId, content_ids: ids, offer_type: typeOf(items, opts.type),
    items: items.map((i) => ({ id: i.id, name: i.name, kind: i.kind, price_cents: i.price_cents })), original_value: original, offered_value: offered,
    customer_value: opts.customer ?? null, offer_status: status, expiration_date: exp, rounds: opts.customer != null ? 1 : 0 }).select("*").single();
  if (error) throw new Error("oferta: " + error.message);
  return data as Offer;
}
/** Ofertas recusadas recentes para o mesmo conjunto (evita repetir sem mudança de contexto). */
export async function recentlyRejected(ws: string, leadId: string, ids: string[], days = 7) {
  const { data } = await sb.from("offers").select("offered_value,created_at").eq("workspace_id", ws).eq("lead_id", leadId).eq("offer_status", "REJECTED")
    .gte("updated_at", new Date(Date.now() - days * 86_400_000).toISOString()).contains("content_ids", ids).limit(5);
  return (data || []).filter((o: any) => true);
}

/** Memória comercial resumida para o contexto da IA (sem mínimos). */
export async function commercialMemory(ws: string, leadId: string) {
  const [{ data: offers }, { data: conv }, { data: lead }] = await Promise.all([
    sb.from("offers").select("id,content_ids,items,offer_type,original_value,offered_value,customer_value,offer_status,expiration_date,order_id,created_at").eq("workspace_id", ws).eq("lead_id", leadId)
      .neq("offer_status", "SUPERSEDED").order("created_at", { ascending: false }).limit(8),
    sb.from("conversations").select("sales_stage,last_message_at").eq("workspace_id", ws).eq("lead_id", leadId).maybeSingle(),
    sb.from("leads").select("do_not_contact").eq("workspace_id", ws).eq("id", leadId).maybeSingle(),
  ]);
  const fmt = (o: any) => ({ offer_id: o.id, items: (o.items || []).map((i: any) => i.name), item_ids: o.content_ids, list: o.original_value, offered: o.offered_value,
    customer_proposed: o.customer_value ?? undefined, status: o.offer_status, expired: Date.parse(o.expiration_date) < Date.now() || undefined, has_order: !!o.order_id || undefined });
  const list = (offers || []).map(fmt);
  return {
    sales_stage: conv?.sales_stage || "LEAD",
    open_offer: list.find((o) => OPEN.includes(o.status) && !o.expired) || null,
    rejected: list.filter((o) => o.status === "REJECTED").map((o) => ({ items: o.items, offered: o.offered })),
    accepted_values: list.filter((o) => ["ACCEPTED", "CONVERTED"].includes(o.status)).map((o) => ({ items: o.items, value: o.offered })),
    recent_offers: list.slice(0, 5),
    contact_opt_out: !!lead?.do_not_contact,
  };
}

// ============================================================ UPSELL + CROSS-SELL
/** Arquivos e conteúdos que a pessoa já tem (pack expandido) — nunca reoferecer. */
export async function ownedIds(ws: string, leadId: string) {
  const own = await ownedContent(ws, leadId);
  return new Set<string>([...own.purchased, ...own.files.keys()].map((x) => "c:" + x));
}
/** Remove itens já adquiridos e itens que já vêm dentro de um pack da mesma lista. */
export async function cleanCombination(ws: string, leadId: string, items: SaleItem[]) {
  const owned = await ownedIds(ws, leadId);
  const packs = items.filter((i) => i.kind === "PACK").map((i) => stripId(i.id));
  const inside = new Set<string>();
  if (packs.length) for (const files of (await packFiles(ws, packs)).values()) for (const f of files) inside.add("c:" + f.id);
  const removedOwned = items.filter((i) => owned.has(i.id)).map((i) => i.name);
  const removedInside = items.filter((i) => inside.has(i.id)).map((i) => i.name);
  const kept = items.filter((i) => !owned.has(i.id) && !inside.has(i.id));
  return { kept, removedOwned, removedInside };
}
/** Sugestões complementares após uma compra paga: mesmo tema primeiro, outro tipo depois; nada já comprado. */
export async function upsellFor(ws: string, leadId: string, catalog: SaleItem[]) {
  const { data: paid } = await sb.from("orders").select("id,paid_at").eq("workspace_id", ws).eq("lead_id", leadId).eq("status", "pago").order("paid_at", { ascending: false }).limit(1);
  if (!paid?.length) return { ok: false as const, error: "sem_compra_confirmada" };
  // contexto: no máximo uma sugestão por compra, e nada depois de uma recusa recente
  const { data: ev } = await sb.from("negotiation_events").select("situation,created_at").eq("workspace_id", ws).eq("lead_id", leadId)
    .in("situation", ["UPSELL", "RECUSA"]).gte("created_at", paid[0].paid_at || new Date(0).toISOString()).limit(5);
  if ((ev || []).some((e: any) => e.situation === "RECUSA")) return { ok: false as const, error: "cliente_recusou_recentemente" };
  if ((ev || []).some((e: any) => e.situation === "UPSELL")) return { ok: false as const, error: "sugestao_ja_feita_para_esta_compra" };
  const { data: bought } = await sb.from("order_items").select("name,kind,content_id").eq("workspace_id", ws).eq("order_id", paid[0].id);
  const owned = await ownedIds(ws, leadId);
  const words = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  const theme = new Set((bought || []).flatMap((b: any) => words(b.name)));
  const kinds = new Set((bought || []).map((b: any) => b.kind));
  // pack que contém algum arquivo já comprado não é sugerido (seria vender o mesmo arquivo de novo)
  const packIds = catalog.filter((c) => c.kind === "PACK").map((c) => stripId(c.id));
  const pf = packIds.length ? await packFiles(ws, packIds) : new Map();
  const overlaps = (c: SaleItem) => c.kind === "PACK" && (pf.get(stripId(c.id)) || []).some((f: any) => owned.has("c:" + f.id));
  const candidates = catalog.filter((c) => c.id.startsWith("c:") && !owned.has(c.id) && !overlaps(c)).map((c) => {
    const w = words(`${c.name} ${c.description || ""}`);
    const same = w.filter((x) => theme.has(x)).length;
    return { c, score: same * 3 + (kinds.has(c.kind) ? 0 : 2) };
  }).sort((a, b) => b.score - a.score || a.c.price_cents - b.c.price_cents).slice(0, 3).map((x) => x.c);
  await event(ws, leadId, null, "UPSELL", "suggest", null, null, { order_id: paid[0].id, sugestoes: candidates.map((c) => c.name) });
  return { ok: true as const, bought: (bought || []).map((b: any) => b.name), suggestions: candidates };
}

// ============================================================ RECOVERY ENGINE
/** Agenda UMA retomada para a oferta (se o dono ligou a retomada). Substitui a anterior deste contato. */
export async function scheduleRecovery(ws: string, leadId: string, botId: string, offerId: string, rules: Rules) {
  await cancelJobs(ws, "retomada", "leadId", leadId);
  if (!rules.recovery) return;
  await schedule(ws, "retomada", new Date(Date.now() + rules.recoveryHours * 3_600_000), { leadId, botId, offerId, kind: "oferta" });
}
export async function schedulePayReminder(ws: string, leadId: string, botId: string, orderId: string, rules: Rules) {
  if (!rules.recovery) return;
  await schedule(ws, "retomada", new Date(Date.now() + rules.payReminderHours * 3_600_000), { leadId, botId, orderId, kind: "pagamento" });
}
/** Pessoa pediu para não receber mensagens: marca e cancela tudo o que estava agendado para ela. */
export async function optOut(ws: string, leadId: string) {
  await sb.from("leads").update({ do_not_contact: true, do_not_contact_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", leadId);
  await cancelJobs(ws, "retomada", "leadId", leadId);
  await cancelJobs(ws, "lembrete", "leadId", leadId);
  const { data: ords } = await sb.from("orders").select("id").eq("workspace_id", ws).eq("lead_id", leadId).eq("status", "pendente");
  for (const o of ords || []) await cancelJobs(ws, "recuperacao", "orderId", o.id);
  await event(ws, leadId, null, "RECUSA", "opt_out", null, null, { motivo: "pediu para não receber mensagens" });
}
/** Regras para uma retomada poder sair. Devolve o motivo quando não pode. */
export async function canRecover(ws: string, leadId: string): Promise<string | null> {
  const { data: lead } = await sb.from("leads").select("blocked,do_not_contact").eq("workspace_id", ws).eq("id", leadId).maybeSingle();
  if (!lead) return "contato_inexistente";
  if (lead.blocked) return "contato_bloqueado";
  if (lead.do_not_contact) return "pediu_para_nao_receber";
  const { data: conv } = await sb.from("conversations").select("handler").eq("workspace_id", ws).eq("lead_id", leadId).maybeSingle();
  if (conv?.handler === "humano") return "atendimento_humano";
  const { count } = await sb.from("negotiation_events").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("lead_id", leadId)
    .eq("situation", "RETOMADA").gte("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString());
  if ((count || 0) >= 1) return "retomada_recente";
  return null;
}
const fillName = (t: string, name?: string | null) => t.replace(/\{nome\}/g, name && !/^\d+$/.test(name) ? name.split(" ")[0] : "").replace(/\s+([,!?.])/g, "$1").replace(/\s{2,}/g, " ").trim();
/** Texto da retomada (configurável). Sem pressão e sem inventar desconto. */
export function recoveryText(rules: Rules, kind: "oferta" | "pagamento", item: string, name?: string | null, noEmoji = false) {
  const it = item.charAt(0).toLowerCase() + item.slice(1);
  if (noEmoji) {
    const P = [`oii{, nome}, vi que o pix da ${it} ficou em aberto. se ainda quiser é só pagar que chega na hora, e se mudou de ideia tá tudo bem`,
      `oii{, nome}! o pix da ${it} ainda tá aqui esperando, viu? se quiser é só pagar. se não der agora, sem problema`];
    const O = [`oii{, nome}, lembrei de vc. a ${it} ainda tá aqui se quiser, viu?`, `oii{, nome}! passando só pra dizer que a ${it} ainda tá disponível pra vc`];
    const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)];
    const txt = kind === "pagamento" ? pick(P) : rules.recoveryText ? rules.recoveryText.replace(/\{item\}/g, it) : pick(O);
    return txt.replace(/\{, nome\}/g, name ? `, ${String(name).split(" ")[0]}` : "").replace(/\{nome\}/g, name ? String(name).split(" ")[0] : "");
  }
  if (kind === "pagamento") return fillName(`Oii {nome}! Vi que o Pix do ${item} ficou em aberto. Se ainda quiser, é só pagar que libera na hora; se mudou de ideia, tudo bem 😊`, name);
  return fillName(rules.recoveryText ? rules.recoveryText.replace(/\{item\}/g, item) : `Oii {nome}! Passando só pra lembrar que o ${item} ainda tá disponível. Se quiser, é só me chamar 😉`, name);
}

/** Ofertas vencidas viram EXPIRED; quem só tinha oferta vencida (sem pedido) vai para LOST no funil. */
export async function expireOffers(count: (k: string) => void) {
  const { data } = await sb.from("offers").update({ offer_status: "EXPIRED" }).in("offer_status", OPEN).lt("expiration_date", new Date().toISOString())
    .is("order_id", null).select("workspace_id,lead_id,id").limit(200);
  for (const o of data || []) {
    const still = await openOffer(o.workspace_id, o.lead_id);
    const { data: cv } = await sb.from("conversations").select("sales_stage").eq("workspace_id", o.workspace_id).eq("lead_id", o.lead_id).maybeSingle();
    if (!still && ["OFFER_PRESENTED", "NEGOTIATING", "OFFER_ACCEPTED"].includes(cv?.sales_stage)) await setStage(o.workspace_id, o.lead_id, "LOST", "oferta expirou", o.id);
    count("oferta_expirada");
  }
}

// ============================================================ VALOR LIVRE
const up5 = (c: number) => Math.ceil(c / 500) * 500;
/** Uma tentativa de subir o valor que o cliente disse (+25%, arredondado para cima de 5 em 5, no mínimo +R$ 5). */
export const raiseFor = (offered: number) => Math.max(up5(offered * 1.25), up5(offered + 500));
/**
 * Surpresa à altura do valor: escolhe fotos/vídeos que a pessoa ainda não tem, cujos preços base somados cabem no valor.
 * Prioriza o que combina com o pedido/preferências e itens de maior valor. Se nada cabe pelo base, leva o item mais barato (o valor já passou do mínimo).
 */
export async function surpriseSelection(ws: string, leadId: string, catalog: SaleItem[], amount: number, hint = "") {
  const owned = await ownedIds(ws, leadId);
  const words = (x: string) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  const want = new Set(words(hint));
  const pool = catalog.filter((c) => (c.kind === "PHOTO" || c.kind === "VIDEO") && c.id.startsWith("c:") && !owned.has(c.id))
    .map((c) => ({ c, match: words(`${c.name} ${c.description || ""}`).filter((w) => want.has(w)).length }))
    .sort((a, b) => b.match - a.match || b.c.price_cents - a.c.price_cents);
  const chosen: SaleItem[] = [];
  let sum = 0;
  for (const { c } of pool) if (sum + c.price_cents <= amount) { chosen.push(c); sum += c.price_cents; }
  if (!chosen.length && pool.length) chosen.push([...pool].sort((a, b) => a.c.price_cents - b.c.price_cents)[0].c);
  return { items: chosen, base_total: chosen.reduce((a, i) => a + i.price_cents, 0) };
}

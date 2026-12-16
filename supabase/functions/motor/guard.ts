// Camada central de validação (Fase 8). Tudo o que a IA pede passa por aqui ANTES da ferramenta,
// e toda resposta passa por aqui ANTES de ir para o WhatsApp. A IA interpreta; o backend decide.
import { sb } from "./engine.ts";

export type Blocked = { stage: "tool" | "reply"; rule: string; tool?: string; detail?: unknown };

// ferramentas que mostram preço/conteúdo ou movem dinheiro/arquivo: exigem maioridade confirmada (conteúdo +18)
export const AGE_GATED = new Set(["search_content", "search_photos", "search_videos", "search_packs", "get_content_details", "get_pack_details",
  "get_content_preview", "send_preview", "calculate_offer", "build_bundle", "compare_products", "get_upsell", "generate_pix", "resend_pix", "renew_pix",
  "send_photo", "send_video", "send_pack", "retry_delivery", "get_upcoming_launches", "reserve_launch", "get_call_options", "book_call"]);
// ferramentas que não podem rodar para contato bloqueado
const COMMERCIAL = new Set([...AGE_GATED, "register_decision", "check_payment", "get_payment_details", "cancel_payment", "get_order_status",
  "get_delivery_status", "get_order_delivery"]);
const ID_RE = /^(c:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type GuardTurn = { lead: { id: string; workspace_id: string; blocked?: boolean }; ai: any; s: any; dry: boolean; catalog?: { id: string }[]; blocked?: Blocked[] };

/** Antes da ferramenta. Devolve null (pode executar) ou o erro que a IA recebe. */
export async function beforeTool(t: GuardTurn, name: string, args: any, known: Set<string>): Promise<any | null> {
  const deny = (rule: string, extra: Record<string, unknown> = {}) => { (t.blocked ||= []).push({ stage: "tool", rule, tool: name }); return { ok: false, error: rule, blocked_by: "validacao_central", ...extra }; };
  // o cliente de qualquer ação é SEMPRE o da conversa (o servidor sabe quem é); um customer_id vindo do modelo é descartado
  if (args && "customer_id" in args) {
    if (String(args.customer_id) !== t.lead.id) (t.blocked ||= []).push({ stage: "tool", rule: "customer_id_do_modelo_ignorado", tool: name });
    delete args.customer_id;
  }
  if (!known.has(name)) return deny("ferramenta_inexistente", { hint: "use só as ferramentas listadas" });
  if (t.lead.blocked && COMMERCIAL.has(name)) return deny("cliente_bloqueado");
  if (t.ai?.adult && !t.s?.ageOk && AGE_GATED.has(name)) return deny("age_not_confirmed", { hint: "pergunte (de leve) se a pessoa é maior de 18 e use register_age" });
  if (t.dry) return null;
  const ws = t.lead.workspace_id;
  // pedido citado precisa ser deste cliente
  if (args?.order_id && String(args.order_id) !== "teste") {
    const { data: o } = await sb.from("orders").select("lead_id").eq("workspace_id", ws).eq("id", String(args.order_id)).maybeSingle();
    if (!o) return deny("pedido_inexistente");
    if (o.lead_id !== t.lead.id) return deny("pedido_de_outro_cliente");
  }
  // conteúdo citado por id precisa existir no catálogo deste agente (ou ser de um pedido deste cliente — conferido pela entrega)
  const ids = [args?.content_id, args?.pack_id, ...(Array.isArray(args?.item_ids) ? args.item_ids : []), ...(Array.isArray(args?.ids) ? args.ids : [])]
    .filter((x) => typeof x === "string" && ID_RE.test(x)) as string[];
  if (ids.length && !/^send_|retry_delivery|get_delivery_status/.test(name)) {
    const cat = new Set((t.catalog || []).map((c) => c.id));
    const rest = ids.filter((i) => !cat.has(i) && !cat.has("c:" + i)).map((i) => i.replace(/^c:/, ""));
    if (rest.length) { // confere no banco: existe neste workspace como conteúdo ou produto?
      const [c1, p1] = await Promise.all([sb.from("contents").select("id").eq("workspace_id", ws).neq("status", "arquivado").in("id", rest), sb.from("products").select("id").eq("workspace_id", ws).in("id", rest)]);
      const have = new Set([...(c1.data || []), ...(p1.data || [])].map((x: any) => String(x.id)));
      if (rest.some((i) => !have.has(i))) return deny("conteudo_inexistente", { hint: "use só ids devolvidos pela busca" });
    }
  }
  return null;
}

/** Fatos comprovados pelas ferramentas deste turno (nada do texto do modelo conta). */
export function factsOf(results: { tool: string; res: any }[]) {
  const okR = results.filter((r) => r.res?.ok);
  const approved = okR.some((r) => r.res.payment_status === "APPROVED" || r.res.status === "PAID" || r.res.payment === "confirmado");
  const sent = okR.some((r) => /^prontinho/i.test(String(r.res.say || "")) || ["SENT", "DELIVERED"].includes(r.res.order_state)
    || (r.res.delivery?.total > 0 && r.res.delivery.sent === r.res.delivery.total)
    || (r.res.deliveries?.total > 0 && r.res.deliveries.sent === r.res.deliveries.total)); // check_payment / get_order_status informam as entregas
  const pix = okR.some((r) => ["generate_pix", "resend_pix", "renew_pix", "book_call"].includes(r.tool) && (r.res.order_id || r.res.existing_order));
  return { approved, sent, pix };
}

const cents = (s: string) => Math.round(Number(s.replace(/\./g, "").replace(",", ".")) * 100);
/** Valores em dinheiro que a resposta pode citar: catálogo, ferramentas deste turno e o que o próprio cliente disse/foi dito antes. */
export function allowedValues(catalog: { price_cents: number; min_cents?: number }[], results: { res: any }[], extra: Iterable<number>, history: string[]) {
  const set = new Set<number>(extra);
  const prices = catalog.map((c) => c.price_cents).filter((x) => x > 0);
  for (const c of catalog) { set.add(c.price_cents); if (c.min_cents) set.add(c.min_cents); }
  for (let i = 0; i < prices.length; i++) for (let j = i; j < prices.length; j++) set.add(prices[i] + prices[j]);
  const txt = JSON.stringify(results.map((r) => r.res)) + " " + history.join(" ");
  for (const m of txt.matchAll(/R\$\s?([\d.]+(?:,\d{1,2})?)/gi)) set.add(cents(m[1]));
  for (const m of txt.matchAll(/"[a-z_]*(?:cents|_value|amount|price)[a-z_]*":\s?(\d+)/gi)) set.add(Number(m[1]));
  for (const m of txt.matchAll(/"[a-z_]*reais[a-z_]*":\s?([\d.]+)/gi)) set.add(Math.round(Number(m[1]) * 100));
  return set;
}

const PAY_CLAIM = /(pagamento (foi |j[aá] (foi )?|t[aá] )?(confirmado|aprovado|identificado)|j[aá] caiu|caiu aqui|recebi (o )?seu pagamento|seu pix (caiu|foi aprovado))/i;
const SENT_CLAIM = /(prontinho!? seu conte[uú]do foi enviado|prontinho,? j[aá] t[aá] a[ií]|j[aá] te (enviei|mandei|entreguei)|(entreguei|foi entregue|foram entregues)|(enviei|mandei|liberei) (as|os|a|o|seu|sua|tudo)\b|(conte[uú]do|arquivo|foto|v[ií]deo|pack)s? (j[aá] )?(foi|foram) (enviad|liberad))/i;
const PIX_CLAIM = /((gerei|criei) (o |seu |um )?pix|aqui est[aá] (o seu |o |seu )?pix|segue (o seu |o |seu )?pix|(enviei|mandei|reenviei)( pra voc[eê]| pra vc)? (o |seu |um |o seu )?(novo )?pix)/i;
const ABOUT_PIX = /\b(pix|c[oó]digo|copia e cola|qr|cobran[cç]a|link de pagamento)\b/i;

/** Depois do modelo, antes do WhatsApp: remove afirmações sem prova e valores inventados. */
export function checkReply(replies: string[], action: string, facts: ReturnType<typeof factsOf>, allowed: Set<number>, blocked: Blocked[]) {
  const all = replies.join(" ");
  const why: string[] = [];
  const NEG = /\b(n[aã]o|ainda n[aã]o|assim que|quando)\b[^.!?]{0,20}\b(caiu|cair|confirm|aprov|receb)/i; // "ainda não caiu", "assim que cair": não é afirmação
  const sentences = replies.join(" ").split(/(?<=[.!?])\s+/);
  if (sentences.some((x) => PAY_CLAIM.test(x) && !NEG.test(x)) && !facts.approved) why.push("afirmou_pagamento_sem_confirmacao");
  // "já te enviei o Pix" é sobre a cobrança, não sobre o conteúdo: a frase que fala de Pix não conta como entrega
  const contentSentences = replies.join(" ").split(/(?<=[.!?])\s+/).filter((x) => !ABOUT_PIX.test(x)).join(" ");
  if (SENT_CLAIM.test(contentSentences) && !facts.sent) why.push("afirmou_entrega_sem_confirmacao");
  if (PIX_CLAIM.test(all) && !facts.pix) why.push("afirmou_pix_sem_gerar");
  if (action === "GENERATE_PAYMENT" && !facts.pix) why.push("acao_pix_sem_ferramenta");
  if (action === "DELIVER_CONTENT" && !facts.sent && !facts.approved) why.push("acao_entrega_sem_ferramenta");
  if (why.length) {
    for (const w of why) blocked.push({ stage: "reply", rule: w, detail: replies });
    // tira só as frases que afirmam o que nenhuma ferramenta confirmou; o resto da conversa continua (sem frase pronta de robô)
    const bad = (sent: string) => (PAY_CLAIM.test(sent) && !NEG.test(sent) && !facts.approved) || (SENT_CLAIM.test(sent) && !ABOUT_PIX.test(sent) && !facts.sent) || (PIX_CLAIM.test(sent) && !facts.pix);
    const kept = replies.map((r) => r.split(/(?<=[.!?])\s+/).filter((sent) => !bad(sent)).join(" ").trim()).filter((r) => r.replace(/[^\p{L}]/gu, "").length >= 12);
    return { replies: kept.length ? kept : ["hmm, deixa eu ver isso direitinho aqui, só um minutinho"], changed: true };
  }
  // preço inventado: tira só a frase com o valor que nenhuma fonte autorizou
  const bad: number[] = [];
  const out = replies.map((r) => r.split(/(?<=[.!?])\s+/).filter((sent) => {
    const vals = [...sent.matchAll(/R\$\s?([\d.]+(?:,\d{1,2})?)/gi)].map((m) => cents(m[1]));
    const inv = vals.filter((v) => !allowed.has(v));
    bad.push(...inv);
    return !inv.length;
  }).join(" ").trim()).filter(Boolean);
  if (bad.length) {
    blocked.push({ stage: "reply", rule: "valor_nao_autorizado", detail: { valores: bad.map((b) => b / 100), antes: replies } });
    return { replies: out.length ? out : ["deixa eu conferir o valor certinho e já te falo"], changed: true };
  }
  return { replies, changed: false };
}

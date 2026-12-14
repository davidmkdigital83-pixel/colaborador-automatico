// Gabi AI — Fase 6: Payment Adapter.
// Camada única entre a Gabi e o motor financeiro que já existe. NÃO é outro motor:
//  - cobrança: usa o createPix existente (mesma chamada ao Mercado Pago, mesmo pedido, mesma referência interna);
//  - confirmação: o mesmo endpoint /mp-webhook (agora com validação de assinatura) e o mesmo fulfill (liberação idempotente);
//  - aqui só ficam: contrato de dados, estados financeiros, log auditável, reconsulta, cancelamento e renovação.
// Contrato do resultado (create_payment / get_payment_details):
//   { payment_id, order_id, transaction_reference, amount, pix_copy_paste, qr_code?, expiration_date, payment_status }
import { sb, secrets, createPix, fulfill, Bot, Lead, Out } from "./engine.ts";
import { paymentMatches } from "./pricing.ts";

export type FinStatus = "PENDING" | "APPROVED" | "EXPIRED" | "CANCELLED" | "REFUNDED" | "REJECTED" | "ERROR";
type Gw = { id: string; status: string; status_detail?: string | null; transaction_amount: number; external_reference: string; date_approved?: string | null; date_of_expiration?: string | null };
type GwResult = { ok: true; p: Gw } | { ok: false; error: "comunicacao" | "nao_encontrado" | "nao_configurado"; detail?: string };
const MP = "https://api.mercadopago.com/v1/payments";
const isTestPayment = (id: string) => String(id).startsWith("teste_");

// ============================================================ GATEWAY (Mercado Pago real ou homologação para "teste_…")
async function mpFetch(token: string, path: string, init: RequestInit = {}) {
  const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 10_000);
  try { return await fetch(`${MP}${path}`, { ...init, signal: ctrl.signal, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) } }); }
  finally { clearTimeout(tm); }
}
export async function gatewayGet(ws: string, paymentId: string): Promise<GwResult> {
  if (isTestPayment(paymentId)) {
    const { data } = await sb.from("gateway_test_payments").select("*").eq("payment_id", paymentId).maybeSingle();
    if (!data) return { ok: false, error: "nao_encontrado" };
    if (data.fail) return { ok: false, error: "comunicacao", detail: "falha simulada" };
    return { ok: true, p: { id: data.payment_id, status: data.status, status_detail: data.status_detail, transaction_amount: Number(data.transaction_amount), external_reference: data.external_reference } };
  }
  const sec = await secrets(ws);
  if (!sec.mp_access_token) return { ok: false, error: "nao_configurado" };
  try {
    const r = await mpFetch(sec.mp_access_token, `/${encodeURIComponent(paymentId)}`);
    if (r.status === 404) return { ok: false, error: "nao_encontrado" };
    if (!r.ok) return { ok: false, error: "comunicacao", detail: `HTTP ${r.status}` };
    return { ok: true, p: await r.json() };
  } catch (e) { return { ok: false, error: "comunicacao", detail: (e as Error).message }; }
}
async function gatewayCancel(ws: string, paymentId: string): Promise<{ ok: boolean; error?: string }> {
  if (isTestPayment(paymentId)) {
    const { data } = await sb.from("gateway_test_payments").update({ status: "cancelled", status_detail: "by_collector", updated_at: new Date().toISOString() })
      .eq("payment_id", paymentId).eq("status", "pending").eq("fail", false).select("payment_id").maybeSingle();
    return data ? { ok: true } : { ok: false, error: "nao_cancelavel" };
  }
  const sec = await secrets(ws);
  if (!sec.mp_access_token) return { ok: false, error: "nao_configurado" };
  try {
    const r = await mpFetch(sec.mp_access_token, `/${encodeURIComponent(paymentId)}`, { method: "PUT", body: JSON.stringify({ status: "cancelled" }) });
    return r.ok ? { ok: true } : { ok: false, error: `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: (e as Error).message }; }
}

// ============================================================ ESTADOS FINANCEIROS
export function financialStatusOf(p: Gw, matches: boolean): FinStatus {
  switch (p.status) {
    case "approved": return matches ? "APPROVED" : "ERROR";
    case "pending": case "in_process": case "authorized": case "in_mediation": return "PENDING";
    case "rejected": return "REJECTED";
    case "cancelled": return p.status_detail === "expired" ? "EXPIRED" : "CANCELLED";
    case "expired": return "EXPIRED";
    case "refunded": case "charged_back": return "REFUNDED";
    default: return "ERROR";
  }
}
export const CUSTOMER_MESSAGE: Record<FinStatus, string> = {
  PENDING: "Seu PIX ainda está aguardando confirmação, tá? Assim que confirmar, libero seu pedido.",
  APPROVED: "Prontinho, seu pagamento foi confirmado. ❤️",
  EXPIRED: "Esse código PIX expirou. Se ainda quiser, posso gerar outro pra você.",
  CANCELLED: "Esse PIX foi cancelado. Se quiser, posso gerar outro.",
  REJECTED: "Esse pagamento não foi aprovado pelo banco. Se quiser, posso gerar um novo PIX.",
  REFUNDED: "Esse pagamento foi reembolsado.",
  ERROR: "Deixa eu conferir esse pagamento com a equipe e já te retorno, tá?",
};

async function logEvent(row: Record<string, unknown>) {
  const { data, error } = await sb.from("payment_events").insert(row).select("id").maybeSingle();
  if (error?.code === "23505") return { duplicate: true as const };
  return { id: data?.id as number | undefined };
}

// ============================================================ PROCESSAMENTO (webhook, reconsulta e ferramentas usam o MESMO caminho)
/**
 * Consulta o pagamento no gateway oficial e aplica o resultado. Nunca usa dados vindos na notificação.
 * Idempotente: repetir não cria cobrança, não muda estado indevidamente e não duplica entrega.
 */
export async function applyGatewayPayment(ws: string, paymentId: string, ctx: { source: "webhook" | "reconcile" | "tool" | "cancel" | "test"; eventKey?: string | null; signature?: string }) {
  if (ctx.eventKey) {
    const first = await logEvent({ workspace_id: ws, mp_payment_id: paymentId, source: ctx.source, event_key: ctx.eventKey, signature: ctx.signature || null, ok: true, detail: { etapa: "recebido" } });
    if ("duplicate" in first) return { ok: true, duplicate: true as const };
  }
  const gw = await gatewayGet(ws, paymentId);
  if (!gw.ok) {
    await sb.from("payments").update({ last_checked_at: new Date().toISOString(), last_error: gw.error + (gw.detail ? `: ${gw.detail}` : "") }).eq("provider", "mercadopago").eq("mp_payment_id", paymentId);
    if (gw.error !== "nao_encontrado" || ctx.source !== "reconcile")
      await logEvent({ workspace_id: ws, mp_payment_id: paymentId, source: ctx.source, signature: ctx.signature || null, ok: false, detail: { erro: gw.error, detalhe: gw.detail || null } });
    return { ok: false, error: gw.error, retry: gw.error === "comunicacao" };
  }
  const p = gw.p;
  const orderId = String(p.external_reference || "");
  const { data: o } = orderId ? await sb.from("orders").select("id,lead_id,amount_cents,bump_cents,payment_id,status").eq("workspace_id", ws).eq("id", orderId).maybeSingle() : { data: null };
  if (!o) {
    await logEvent({ workspace_id: ws, mp_payment_id: String(p.id), source: ctx.source, signature: ctx.signature || null, gateway_status: p.status, ok: false, detail: { erro: "pedido_inexistente", referencia: orderId || null } });
    return { ok: false, error: "pedido_inexistente" };
  }
  // o pagamento consultado precisa ser o desse pedido (identificador) e, se aprovado, com o valor exato
  if (String(o.payment_id || "") !== String(p.id)) {
    await logEvent({ workspace_id: ws, order_id: o.id, mp_payment_id: String(p.id), source: ctx.source, gateway_status: p.status, ok: false, detail: { erro: "pagamento_de_outro_pedido", esperado: o.payment_id } });
    return { ok: false, error: "pagamento_nao_corresponde" };
  }
  const matches = p.status !== "approved" || paymentMatches(o, p);
  const fin = financialStatusOf(p, matches);
  const amount = Math.round(Number(p.transaction_amount || 0) * 100);
  const { data: before } = await sb.from("payments").select("financial_status").eq("provider", "mercadopago").eq("mp_payment_id", String(p.id)).maybeSingle();
  // registro bruto (mesmo comportamento do webhook anterior)
  await sb.from("payments").upsert({ workspace_id: ws, order_id: o.id, provider: "mercadopago", mp_payment_id: String(p.id), amount_cents: amount,
    status: !matches ? "divergente" : p.status || "desconhecido", status_detail: p.status_detail || null, transaction_reference: o.id,
    confirmed_at: fin === "APPROVED" ? (p.date_approved || new Date().toISOString()) : null, last_checked_at: new Date().toISOString(), last_error: null,
    updated_at: new Date().toISOString() }, { onConflict: "provider,mp_payment_id" });
  let transition = "sem_mudanca";
  if (before?.financial_status !== fin) {
    const { error } = await sb.from("payments").update({ financial_status: fin }).eq("provider", "mercadopago").eq("mp_payment_id", String(p.id));
    transition = error ? "bloqueada" : "aplicada";
  }
  // efeitos no pedido (mesmos do motor anterior) — o pedido só vira pago pelo fulfill existente, que é atômico
  let delivery: Record<string, unknown> | undefined;
  if (fin === "APPROVED") {
    await fulfill(ws, o.id);
    const { data: d } = await sb.from("deliveries").select("status").eq("workspace_id", ws).eq("order_id", o.id);
    delivery = { arquivos: (d || []).length, enviados: (d || []).filter((x) => x.status === "enviado").length, falhas: (d || []).filter((x) => x.status === "falhou").length };
  } else if (fin === "ERROR" && p.status === "approved") {
    await sb.from("orders").update({ status: "divergente" }).eq("workspace_id", ws).eq("id", o.id).neq("status", "pago");
  } else if (fin === "EXPIRED" || fin === "REJECTED") {
    await sb.from("orders").update({ status: "expirado" }).eq("workspace_id", ws).eq("id", o.id).eq("status", "pendente");
  } else if (fin === "CANCELLED") {
    await sb.from("orders").update({ status: "cancelado" }).eq("workspace_id", ws).eq("id", o.id).eq("status", "pendente");
  } else if (fin === "REFUNDED") {
    await sb.from("orders").update({ status: p.status === "charged_back" ? "estorno" : "reembolsado" }).eq("workspace_id", ws).eq("id", o.id).eq("status", "pago");
  }
  if (!(ctx.source === "reconcile" && transition === "sem_mudanca")) // reconsulta sem novidade não polui o log (last_checked_at já registra)
  await logEvent({ workspace_id: ws, order_id: o.id, mp_payment_id: String(p.id), source: ctx.source, signature: ctx.signature || null, gateway_status: p.status,
    status_before: before?.financial_status || null, status_after: transition === "bloqueada" ? before?.financial_status : fin, amount_cents: amount, ok: transition !== "bloqueada" && fin !== "ERROR",
    detail: { transicao: transition, valor_confere: matches, entrega: delivery || null } });
  return { ok: true, order_id: o.id, lead_id: o.lead_id, financial_status: (transition === "bloqueada" ? before?.financial_status : fin) as FinStatus, changed: transition === "aplicada", delivery };
}

// ============================================================ create_payment
/**
 * Gera a cobrança PIX de um pedido ACEITO. Valida: cliente, oferta aceita deste cliente, itens e valor iguais aos da oferta, oferta dentro da validade.
 * Depois usa o createPix existente (que registra o pedido com id único e chama o Mercado Pago).
 */
export async function createPayment(c: { bot: Bot; lead: Lead; agent: any; products: any[]; s: any; queue?: Out[]; offerId: string;
  items: { id: string; name: string; kind: string; price_cents: number }[]; amount: number; description?: string; source?: "create" | "renew" }) {
  const ws = c.lead.workspace_id;
  const { data: lead } = await sb.from("leads").select("id,blocked").eq("workspace_id", ws).eq("id", c.lead.id).maybeSingle();
  if (!lead || lead.blocked) return { ok: false as const, error: "cliente_invalido" };
  const { data: of } = await sb.from("offers").select("id,lead_id,content_ids,offered_value,offer_status,expiration_date,order_id").eq("workspace_id", ws).eq("id", c.offerId).maybeSingle();
  const key = (a: string[]) => [...a].sort().join("+");
  if (!of || of.lead_id !== c.lead.id) return { ok: false as const, error: "pedido_nao_aceito" };
  if (of.offer_status !== "ACCEPTED") return { ok: false as const, error: "pedido_nao_aceito" };
  if (of.order_id) return { ok: false as const, error: "oferta_ja_tem_cobranca" };
  if (Date.parse(of.expiration_date) < Date.now()) return { ok: false as const, error: "oferta_vencida" };
  if (!Number.isInteger(c.amount) || c.amount <= 0 || of.offered_value !== c.amount) return { ok: false as const, error: "valor_diferente_do_aceito" };
  if (key(of.content_ids) !== key(c.items.map((i) => i.id))) return { ok: false as const, error: "itens_diferentes_do_aceito" };
  // reserva atômica da oferta: só um processo gera a cobrança; os demais esperam e recebem a mesma (Fase 8)
  const nowIso = new Date().toISOString();
  const { data: got } = await sb.from("offers").update({ charge_lock_until: new Date(Date.now() + 60_000).toISOString() }).eq("id", c.offerId).is("order_id", null)
    .or(`charge_lock_until.is.null,charge_lock_until.lt.${nowIso}`).select("id");
  if (!got?.length) {
    for (let i = 0; i < 12; i++) {
      await new Promise((res) => setTimeout(res, 800));
      const { data: o2 } = await sb.from("offers").select("order_id").eq("id", c.offerId).maybeSingle();
      if (o2?.order_id) { const det = await getPaymentDetails(ws, c.lead.id, o2.order_id); if (det.ok) return { ok: true as const, payment: det.payment, existing: true }; }
    }
    return { ok: false as const, error: "cobranca_em_andamento" };
  }
  c.s.pending = { custom: { items: c.items.map((i) => i.id), amount: c.amount, description: c.description, resolved: c.items }, bumps: [], idx: 99, via: "chat" };
  let r: any;
  try {
    r = await createPix(c.bot, c.lead, c.agent, c.products, c.s, { queue: c.queue });
    if (r?.orderId && !r.error) await sb.from("offers").update({ order_id: r.orderId }).eq("id", c.offerId); // antes de soltar a reserva
  }
  finally { await sb.from("offers").update({ charge_lock_until: null }).eq("id", c.offerId); }
  if (r.error || !r.orderId) {
    await logEvent({ workspace_id: ws, source: c.source || "create", ok: false, amount_cents: c.amount, detail: { erro: r.error || "sem_pedido", oferta: c.offerId } });
    return { ok: false as const, error: r.error || "falha_ao_gerar" };
  }
  const det = await getPaymentDetails(ws, c.lead.id, r.orderId);
  // homologação: cobrança de teste ganha um registro no gateway simulado (nada vai ao Mercado Pago)
  if (det.ok && isTestPayment(det.payment.payment_id))
    await sb.from("gateway_test_payments").upsert({ payment_id: det.payment.payment_id, status: "pending", transaction_amount: c.amount / 100, external_reference: r.orderId });
  await logEvent({ workspace_id: ws, order_id: r.orderId, mp_payment_id: det.ok ? det.payment.payment_id : null, source: c.source || "create", gateway_status: "pending",
    status_after: "PENDING", amount_cents: c.amount, ok: true, detail: { oferta: c.offerId, itens: c.items.map((i) => i.name) } });
  return det.ok ? { ok: true as const, payment: det.payment } : { ok: false as const, error: "falha_ao_ler_cobranca" };
}

// ============================================================ get_payment_details / get_payment_status
async function orderOfLead(ws: string, leadId: string, orderId?: string) {
  let q = sb.from("orders").select("id,lead_id,status,amount_cents,bump_cents,payment_id,pix_code,product_name,created_at").eq("workspace_id", ws).eq("lead_id", leadId);
  q = orderId ? q.eq("id", orderId) : q.order("created_at", { ascending: false }).limit(1);
  const { data } = await q.maybeSingle();
  return data as any;
}
export async function getPaymentDetails(ws: string, leadId: string, orderId?: string) {
  const o = await orderOfLead(ws, leadId, orderId);
  if (!o) return { ok: false as const, error: "pedido_nao_encontrado" };   // inclui pedido de outro cliente
  const { data: p } = await sb.from("payments").select("*").eq("workspace_id", ws).eq("order_id", o.id).eq("mp_payment_id", String(o.payment_id || "")).maybeSingle();
  if (!p) return { ok: false as const, error: "pagamento_nao_encontrado", order_id: o.id };
  return { ok: true as const, payment: { payment_id: p.mp_payment_id as string, order_id: o.id as string, transaction_reference: p.transaction_reference as string,
    amount: p.amount_cents as number, pix_copy_paste: p.pix_copy_paste as string, qr_code: undefined as string | undefined, expiration_date: p.expiration_date as string,
    payment_status: p.financial_status as FinStatus, confirmed_at: p.confirmed_at as string | null, last_checked_at: p.last_checked_at as string | null, last_error: p.last_error as string | null } };
}
/** Status real. Com refresh, reconsulta o gateway (no máximo a cada 20 s por pedido) antes de responder. */
export async function getPaymentStatus(ws: string, leadId: string, orderId?: string, refresh = true) {
  let d = await getPaymentDetails(ws, leadId, orderId);
  if (!d.ok) return d;
  const recent = !d.payment.last_error && d.payment.last_checked_at && Date.now() - Date.parse(d.payment.last_checked_at) < 20_000;
  let comm: string | undefined;
  if (refresh && ["PENDING", "ERROR", "EXPIRED", "CANCELLED"].includes(d.payment.payment_status) && !recent) {
    const r = await applyGatewayPayment(ws, d.payment.payment_id, { source: "tool" });
    if (!r.ok && "retry" in r && r.retry) comm = "gateway_indisponivel";
    d = await getPaymentDetails(ws, leadId, d.payment.order_id);
    if (!d.ok) return d;
  }
  const { data: dl } = await sb.from("deliveries").select("status,state").eq("workspace_id", ws).eq("order_id", d.payment.order_id);
  const st = d.payment.payment_status;
  return { ok: true as const, order_id: d.payment.order_id, payment_status: st, amount: d.payment.amount, expires_at: d.payment.expiration_date,
    delivery: { total: (dl || []).length, sent: (dl || []).filter((x) => ["SENT", "DELIVERED", "READ"].includes(x.state)).length }, // só o que o WhatsApp confirmou
    gateway_unavailable: comm, customer_message: comm && st === "PENDING" ? CUSTOMER_MESSAGE.PENDING : CUSTOMER_MESSAGE[st] };
}

// ============================================================ cancel_payment
export async function cancelPayment(ws: string, leadId: string, orderId?: string, reason = "") {
  const o = orderId ? await orderOfLead(ws, leadId, orderId) : (await sb.from("orders").select("id,status,payment_id").eq("workspace_id", ws).eq("lead_id", leadId).eq("status", "pendente")
    .order("created_at", { ascending: false }).limit(1).maybeSingle()).data;
  if (!o) return { ok: false as const, error: "pedido_nao_encontrado" };
  if (o.status !== "pendente") return { ok: false as const, error: "pedido_nao_pendente", order_status: o.status };
  const g = await gatewayCancel(ws, String(o.payment_id));
  await logEvent({ workspace_id: ws, order_id: o.id, mp_payment_id: o.payment_id, source: "cancel", ok: g.ok, detail: { motivo: reason || null, erro: g.error || null } });
  // seja qual for a resposta do cancelamento, o estado aplicado é o que o gateway informa (se já tinha sido pago, vale o pagamento)
  const r = await applyGatewayPayment(ws, String(o.payment_id), { source: "cancel" });
  return { ok: g.ok || (r.ok && r.financial_status === "CANCELLED"), order_id: o.id, payment_status: r.ok ? r.financial_status : undefined, error: g.ok ? undefined : g.error };
}

// ============================================================ PAYMENT RECOVERY
/** Reconsulta PIX pendentes (e com erro de comunicação) que o aviso automático ainda não resolveu. Sem criar cobranças. */
export async function reconcilePayments(count: (k: string) => void, limit = 15, onlyPaymentIds?: string[]) {
  const now = Date.now();
  if (onlyPaymentIds) { // usado pelos testes: mesmas regras, só para as cobranças indicadas
    const { data } = await sb.from("payments").select("workspace_id,mp_payment_id").in("financial_status", ["PENDING", "ERROR"]).in("mp_payment_id", onlyPaymentIds)
      .lt("created_at", new Date(now - 3 * 60_000).toISOString());
    for (const p of data || []) { await applyGatewayPayment(p.workspace_id, p.mp_payment_id, { source: "reconcile" }); count("pagamento_reconsultado"); }
    return;
  }
  const { data } = await sb.from("payments").select("workspace_id,mp_payment_id,last_checked_at").in("financial_status", ["PENDING", "ERROR"])
    .lt("created_at", new Date(now - 3 * 60_000).toISOString()).gt("created_at", new Date(now - 72 * 3_600_000).toISOString())
    .or(`last_checked_at.is.null,last_checked_at.lt.${new Date(now - 10 * 60_000).toISOString()}`).order("last_checked_at", { ascending: true, nullsFirst: true }).limit(limit);
  for (const p of data || []) { await applyGatewayPayment(p.workspace_id, p.mp_payment_id, { source: "reconcile" }); count("pagamento_reconsultado"); }
}
/**
 * Renovação de cobrança vencida (ou rejeitada/cancelada): valida que o pedido é do cliente, que não há outro pendente,
 * que os itens continuam à venda e não foram comprados — e gera um novo PIX com os mesmos itens e o mesmo valor.
 */
export async function renewalCheck(ws: string, leadId: string, orderId?: string) {
  const { data: o } = orderId ? await sb.from("orders").select("id,lead_id,status,amount_cents,bump_cents").eq("workspace_id", ws).eq("lead_id", leadId).eq("id", orderId).maybeSingle()
    : await sb.from("orders").select("id,lead_id,status,amount_cents,bump_cents").eq("workspace_id", ws).eq("lead_id", leadId).in("status", ["expirado", "cancelado", "substituido"])
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!o) return { ok: false as const, error: "pedido_nao_encontrado" };
  if (!["expirado", "cancelado", "substituido"].includes(o.status)) return { ok: false as const, error: "pedido_nao_renovavel", order_status: o.status };
  const { count } = await sb.from("orders").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("lead_id", leadId).eq("status", "pendente");
  if (count) return { ok: false as const, error: "ja_existe_pix_pendente" };
  const { data: items } = await sb.from("order_items").select("content_id,product_id,name,kind,list_price_cents").eq("workspace_id", ws).eq("order_id", o.id);
  if (!items?.length) return { ok: false as const, error: "pedido_sem_itens" };
  return { ok: true as const, order: o, amount: o.amount_cents + (o.bump_cents || 0), items: items.map((i: any) => ({ id: i.content_id ? "c:" + i.content_id : i.product_id, name: i.name, kind: i.kind, price_cents: i.list_price_cents })) };
}

// ============================================================ VALIDAÇÃO DA NOTIFICAÇÃO (assinatura x-signature do Mercado Pago)
/** Manifesto oficial: "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" assinado com HMAC-SHA256 (hex) usando o segredo do webhook. */
export async function verifyMpSignature(secret: string, xSignature: string | null, xRequestId: string | null, dataId: string) {
  if (!xSignature) return false;
  const parts = Object.fromEntries(xSignature.split(",").map((kv) => kv.trim().split("=").map((x) => x.trim())).filter((x) => x.length === 2));
  const ts = parts.ts, v1 = parts.v1;
  if (!ts || !v1) return false;
  const id = /^[a-z0-9]+$/i.test(dataId) ? dataId.toLowerCase() : dataId;
  let manifest = `id:${id};`;
  if (xRequestId) manifest += `request-id:${xRequestId};`;
  manifest += `ts:${ts};`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(manifest)));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ v1.toLowerCase().charCodeAt(i);
  return diff === 0;
}

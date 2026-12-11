// TESTES DA FASE 6 (Payment Engine) — POST /motor/test-payment {ws, botId}  (cabeçalho x-cron-secret)
// Ambiente de homologação: contatos 000… geram cobranças "teste_…" (o createPix existente não chama o Mercado Pago para eles)
// e o gateway simulado (gateway_test_payments) faz o papel da API. O webhook testado é o endpoint real (handleNotification).
import { sb, json, getBot, getAgent, upsertLead, conversation, getSession, Lead } from "./engine.ts";
import { handleNotification } from "./mp.ts";
import { createPayment, getPaymentStatus, getPaymentDetails, cancelPayment, renewalCheck, reconcilePayments, applyGatewayPayment, CUSTOMER_MESSAGE } from "./payment_adapter.ts";
import { upsertOffer, rulesOf } from "./sales.ts";
import { runDeliveries } from "./content.ts";
import { getContentFile } from "./catalog.ts";

const PHOTO = { id: "c:4be0717b-9f66-4ff0-9e9d-d50a7d5387da", name: "Foto Pôr do Sol", kind: "PHOTO", price_cents: 1500, min_cents: 1000 };
const PACK = { id: "c:c8012e83-c5ee-4bba-92e7-fd869f2ad804", name: "Pack Verão Completo", kind: "PACK", price_cents: 4000, min_cents: 3000 };
const SECRET = "segredo-de-homologacao";

async function hmac(secret: string, msg: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const ws = String(b.ws || ""), bot = await getBot(String(b.botId || ""));
  if (!ws || !bot) return json({ error: "ws/bot inválidos" }, 400);
  const { agent, products } = await getAgent(ws, bot.agent_id || "");
  const R: { n: number; test: string; pass: boolean; detail: unknown }[] = [];
  const t = async (n: number, test: string, fn: () => Promise<[boolean, unknown]>) => {
    try { const [pass, detail] = await fn(); R.push({ n, test, pass, detail }); } catch (e) { R.push({ n, test, pass: false, detail: "exceção: " + (e as Error).message }); }
  };
  const mkLead = async () => { const l = await upsertLead(bot, `0009${Date.now().toString().slice(-6)}${crypto.getRandomValues(new Uint32Array(1))[0] % 100000}@c.us`, "Teste F6", undefined, undefined); await conversation(l); return l as Lead; };
  const order = async (lead: Lead, items = [PHOTO], amount = 1500) => {
    const of = await upsertOffer(ws, lead.id, bot.agent_id || null, items, items.reduce((a, i) => a + i.price_cents, 0), amount, "ACCEPTED", rulesOf({}));
    const s = await getSession(lead);
    const r = await createPayment({ bot, lead, agent, products, s, queue: [], offerId: of.id, items, amount });
    if (!r.ok) throw new Error("createPayment: " + r.error);
    return r.payment;
  };
  const gw = (pid: string, v: Record<string, unknown>) => sb.from("gateway_test_payments").update({ ...v, updated_at: new Date().toISOString() }).eq("payment_id", pid);
  const hook = (pid: string, opts: { reqId?: string; secret?: string | null; sig?: string | null; wsOverride?: string; body?: unknown } = {}) => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (opts.reqId !== undefined) h["x-request-id"] = opts.reqId;
    if (opts.sig) h["x-signature"] = opts.sig;
    return handleNotification(new Request(`https://teste.local/motor/mp-webhook?ws=${opts.wsOverride ?? ws}`, { method: "POST", headers: h,
      body: JSON.stringify(opts.body ?? { type: "payment", action: "payment.updated", data: { id: pid } }) }), { secretOverride: opts.secret ?? null });
  };
  const fin = async (pid: string) => (await sb.from("payments").select("financial_status,status,last_error").eq("mp_payment_id", pid).maybeSingle()).data;
  const ord = async (id: string) => (await sb.from("orders").select("status,paid_at").eq("workspace_id", ws).eq("id", id).maybeSingle()).data;
  const deliv = async (id: string) => (await sb.from("deliveries").select("content_id,status,state,last_error").eq("workspace_id", ws).eq("order_id", id)).data || [];

  // 1–3: geração, valor e pedido válido
  const leadA = await mkLead();
  let pA: any;
  await t(1, "Geração de PIX", async () => {
    pA = await order(leadA);
    const keys = ["payment_id", "order_id", "transaction_reference", "amount", "pix_copy_paste", "expiration_date", "payment_status"];
    const { count } = await sb.from("payment_events").select("id", { count: "exact", head: true }).eq("order_id", pA.order_id).eq("source", "create");
    return [keys.every((k) => pA[k] != null && pA[k] !== "") && pA.payment_status === "PENDING" && count === 1, { contrato: pA }];
  });
  await t(2, "PIX com valor correto", async () => {
    const { data: o } = await sb.from("orders").select("amount_cents,payment_id,pix_code").eq("workspace_id", ws).eq("id", pA.order_id).single();
    const { data: of } = await sb.from("offers").select("offered_value").eq("order_id", pA.order_id).single();
    const { data: g } = await sb.from("gateway_test_payments").select("transaction_amount,external_reference").eq("payment_id", pA.payment_id).single();
    const ok = o.amount_cents === 1500 && pA.amount === 1500 && of.offered_value === 1500 && Number(g.transaction_amount) === 15 && g.external_reference === pA.order_id
      && pA.transaction_reference === pA.order_id && o.payment_id === pA.payment_id && o.pix_code === pA.pix_copy_paste;
    return [ok, { pedido: o.amount_cents, cobranca: pA.amount, oferta: of.offered_value, gateway: g.transaction_amount, referencia_confere: g.external_reference === pA.order_id }];
  });
  await t(3, "PIX só com pedido válido e aceito", async () => {
    const lead = await mkLead();
    const s = await getSession(lead);
    const before = (await sb.from("orders").select("id", { count: "exact", head: true }).eq("lead_id", lead.id)).count;
    const ofP = await upsertOffer(ws, lead.id, bot.agent_id || null, [PHOTO], 1500, 1500, "PRESENTED", rulesOf({}));
    const r1 = await createPayment({ bot, lead, agent, products, s, queue: [], offerId: ofP.id, items: [PHOTO], amount: 1500 });
    await sb.from("offers").update({ offer_status: "ACCEPTED" }).eq("id", ofP.id);
    const r2 = await createPayment({ bot, lead, agent, products, s, queue: [], offerId: ofP.id, items: [PHOTO], amount: 900 });
    const r3 = await createPayment({ bot, lead: leadA, agent, products, s, queue: [], offerId: ofP.id, items: [PHOTO], amount: 1500 });
    const r4 = await createPayment({ bot, lead, agent, products, s, queue: [], offerId: ofP.id, items: [PACK], amount: 1500 });
    await sb.from("offers").update({ expiration_date: new Date(Date.now() - 60_000).toISOString() }).eq("id", ofP.id);
    const r5 = await createPayment({ bot, lead, agent, products, s, queue: [], offerId: ofP.id, items: [PHOTO], amount: 1500 });
    const after = (await sb.from("orders").select("id", { count: "exact", head: true }).eq("lead_id", lead.id)).count;
    const errs = [r1, r2, r3, r4, r5].map((r: any) => r.error);
    return [[r1, r2, r3, r4, r5].every((r) => !r.ok) && before === after, { oferta_nao_aceita: errs[0], valor_diferente: errs[1], outro_cliente: errs[2], itens_diferentes: errs[3], oferta_vencida: errs[4], pedidos_criados: (after || 0) - (before || 0) }];
  });
  // 4: pendente
  await t(4, "Pagamento pendente", async () => {
    const st = await getPaymentStatus(ws, leadA.id, pA.order_id, true);
    return [st.ok && st.payment_status === "PENDING" && st.customer_message === CUSTOMER_MESSAGE.PENDING, st];
  });
  // 5 + 17: aprovado → entrega
  await t(5, "Pagamento aprovado", async () => {
    await gw(pA.payment_id, { status: "approved", status_detail: "accredited" });
    const r = await hook(pA.payment_id, { reqId: crypto.randomUUID() });
    const f = await fin(pA.payment_id), o = await ord(pA.order_id), st = await getPaymentStatus(ws, leadA.id, pA.order_id, false);
    return [r.status === 200 && f?.financial_status === "APPROVED" && o?.status === "pago" && st.ok && st.customer_message === CUSTOMER_MESSAGE.APPROVED,
      { webhook: r.status, financeiro: f?.financial_status, pedido: o?.status, mensagem: st.ok ? st.customer_message : null }];
  });
  await t(17, "Entrega após confirmação", async () => {
    const d = await deliv(pA.order_id);
    const { data: g } = await sb.from("gabi_orders").select("order_state").eq("workspace_id", ws).eq("order_id", pA.order_id).single();
    // pack: 2 arquivos
    const lead = await mkLead();
    const pk = await order(lead, [PACK], 4000);
    await gw(pk.payment_id, { status: "approved", status_detail: "accredited" });
    await hook(pk.payment_id, { reqId: crypto.randomUUID() });
    const dp = await deliv(pk.order_id);
    // Fase 7: com a extensão, o arquivo fica ACEITO na fila do WhatsApp até a extensão confirmar o envio (não é "enviado" antes disso).
    // O "vídeo" do catálogo de teste é um PNG: o Delivery Engine recusa por formato (correto).
    return [d.length === 1 && d[0].state === "ACCEPTED" && g.order_state === "DELIVERING" && dp.length === 2
      && dp.some((x) => x.content_id === PHOTO.id.slice(2) && x.state === "ACCEPTED") && dp.some((x) => x.state === "FAILED" && x.last_error === "formato_nao_suportado"),
      { foto: d.map((x) => x.state), estado: g.order_state, pack_arquivos: dp.map((x) => `${x.state}${x.last_error ? ":" + x.last_error : ""}`) }];
  });
  // 6: expirado + renovação validada (sem duplicar automaticamente)
  await t(6, "Pagamento expirado (e renovação)", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    await gw(p.payment_id, { status: "cancelled", status_detail: "expired" });
    await hook(p.payment_id, { reqId: crypto.randomUUID() });
    const f = await fin(p.payment_id), o = await ord(p.order_id);
    await reconcilePayments(() => {}, 15, [p.payment_id]);
    const n1 = (await sb.from("orders").select("id", { count: "exact", head: true }).eq("lead_id", lead.id)).count;
    const chk = await renewalCheck(ws, lead.id);
    let renewed: any = null;
    if (chk.ok) {
      const of = await upsertOffer(ws, lead.id, bot.agent_id || null, [PHOTO], 1500, chk.amount, "ACCEPTED", rulesOf({}));
      renewed = await createPayment({ bot, lead, agent, products, s: await getSession(lead), queue: [], offerId: of.id, items: [PHOTO], amount: chk.amount, source: "renew" });
    }
    const st = await getPaymentStatus(ws, lead.id, p.order_id, false);
    const again = await renewalCheck(ws, lead.id); // já existe PIX pendente → não renova de novo
    return [f?.financial_status === "EXPIRED" && o?.status === "expirado" && n1 === 1 && renewed?.ok && renewed.payment.amount === 1500 && !again.ok && st.ok && st.customer_message === CUSTOMER_MESSAGE.EXPIRED,
      { financeiro: f?.financial_status, pedido: o?.status, pedidos_sem_renovar: n1, renovado: renewed?.ok ? renewed.payment.amount : renewed, segunda_renovacao: (again as any).error, mensagem: st.ok ? st.customer_message : null }];
  });
  await t(7, "Pagamento rejeitado", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    await gw(p.payment_id, { status: "rejected", status_detail: "cc_rejected_other_reason" });
    await hook(p.payment_id, { reqId: crypto.randomUUID() });
    const f = await fin(p.payment_id), o = await ord(p.order_id), d = await deliv(p.order_id);
    return [f?.financial_status === "REJECTED" && o?.status === "expirado" && d.length === 0, { financeiro: f?.financial_status, pedido: o?.status, entregas: d.length }];
  });
  await t(8, "Pagamento cancelado", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    const other = await mkLead();
    const wrong = await cancelPayment(ws, other.id, p.order_id, "teste");
    const r = await cancelPayment(ws, lead.id, p.order_id, "cliente desistiu");
    const f = await fin(p.payment_id), o = await ord(p.order_id);
    const { data: g } = await sb.from("gateway_test_payments").select("status").eq("payment_id", p.payment_id).single();
    return [!wrong.ok && r.ok && f?.financial_status === "CANCELLED" && o?.status === "cancelado" && g.status === "cancelled",
      { outro_cliente: wrong.error, cancelado: r.ok, financeiro: f?.financial_status, pedido: o?.status, gateway: g.status }];
  });
  await t(9, "Pagamento reembolsado (e aprovado nunca volta a pendente)", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    await hook(p.payment_id, { reqId: crypto.randomUUID() });
    const d1 = (await deliv(p.order_id)).length;
    await gw(p.payment_id, { status: "refunded", status_detail: "refunded" });
    await hook(p.payment_id, { reqId: crypto.randomUUID() });
    const f = await fin(p.payment_id), o = await ord(p.order_id), d2 = (await deliv(p.order_id)).length;
    const back = await sb.from("payments").update({ financial_status: "PENDING" }).eq("mp_payment_id", p.payment_id);
    const lead2 = await mkLead(); const p2 = await order(lead2);
    await gw(p2.payment_id, { status: "approved" }); await hook(p2.payment_id, { reqId: crypto.randomUUID() });
    const back2 = await sb.from("payments").update({ financial_status: "PENDING" }).eq("mp_payment_id", p2.payment_id);
    return [f?.financial_status === "REFUNDED" && o?.status === "reembolsado" && d1 === d2 && !!back.error && !!back2.error,
      { financeiro: f?.financial_status, pedido: o?.status, entregas_antes: d1, entregas_depois: d2, reembolsado_para_pendente: back.error?.message, aprovado_para_pendente: back2.error?.message }];
  });
  await t(10, "Webhook duplicado", async () => {
    const lead = await mkLead();
    const p = await order(lead, [PACK], 4000);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    const same = crypto.randomUUID();
    const rs = await Promise.all([...Array(5)].map(() => hook(p.payment_id, { reqId: same })).concat([...Array(3)].map(() => hook(p.payment_id, { reqId: crypto.randomUUID() }))));
    const bodies = await Promise.all(rs.map((r) => r.json()));
    const d = await deliv(p.order_id);
    const { count: pays } = await sb.from("payments").select("id", { count: "exact", head: true }).eq("mp_payment_id", p.payment_id);
    const { count: ords } = await sb.from("orders").select("id", { count: "exact", head: true }).eq("lead_id", lead.id);
    const { data: ev } = await sb.from("payment_events").select("event_key").eq("mp_payment_id", p.payment_id).eq("source", "webhook").not("event_key", "is", null);
    const dupIgnored = bodies.filter((x) => x.duplicate).length;
    return [rs.every((r) => r.status === 200) && d.length === 2 && new Set(d.map((x) => x.content_id)).size === 2 && pays === 1 && ords === 1 && dupIgnored === 4 && (ev || []).length === 4,
      { avisos: rs.length, repetidos_ignorados: dupIgnored, entregas: d.length, registros_de_pagamento: pays, pedidos: ords }];
  });
  await t(11, "Webhook inválido", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    const reqId = crypto.randomUUID(), ts = String(Math.floor(Date.now() / 1000));
    const bad = await hook(p.payment_id, { reqId, secret: SECRET, sig: `ts=${ts},v1=${"0".repeat(64)}` });
    const noSig = await hook(p.payment_id, { reqId, secret: SECRET });
    const afterBad = await fin(p.payment_id);
    const noId = await hook("", { body: { type: "payment", data: {} } });
    const wrongWs = await hook(p.payment_id, { reqId: crypto.randomUUID(), wsOverride: crypto.randomUUID() });
    const unknown = await hook("teste_nao_existe_" + reqId.slice(0, 6), { reqId: crypto.randomUUID() });
    const good = await hook(p.payment_id, { reqId, secret: SECRET, sig: `ts=${ts},v1=${await hmac(SECRET, `id:${/^[a-z0-9]+$/i.test(p.payment_id) ? p.payment_id.toLowerCase() : p.payment_id};request-id:${reqId};ts:${ts};`)}` });
    const afterGood = await fin(p.payment_id);
    const { count: inv } = await sb.from("payment_events").select("id", { count: "exact", head: true }).eq("mp_payment_id", p.payment_id).in("signature", ["invalid", "absent"]);
    return [bad.status === 401 && noSig.status === 401 && afterBad?.financial_status === "PENDING" && noId.status === 200 && wrongWs.status === 200 && good.status === 200 && afterGood?.financial_status === "APPROVED" && inv === 2,
      { assinatura_errada: bad.status, sem_assinatura: noSig.status, estado_apos_invalidos: afterBad?.financial_status, sem_id: noId.status, workspace_inexistente: wrongWs.status,
        pagamento_desconhecido: unknown.status, assinatura_correta: good.status, estado_final: afterGood?.financial_status, recusas_registradas: inv }];
  });
  await t(12, "Valor divergente", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited", transaction_amount: 10 });
    await hook(p.payment_id, { reqId: crypto.randomUUID() });
    const f = await fin(p.payment_id), o = await ord(p.order_id), d = await deliv(p.order_id);
    return [f?.financial_status === "ERROR" && o?.status === "divergente" && d.length === 0, { financeiro: f?.financial_status, bruto: f?.status, pedido: o?.status, entregas: d.length }];
  });
  await t(13, "Pedido inexistente", async () => {
    const pid = "teste_orfao_" + crypto.randomUUID().slice(0, 8);
    await sb.from("gateway_test_payments").insert({ payment_id: pid, status: "approved", transaction_amount: 15, external_reference: "or_que_nao_existe" });
    const r = await hook(pid, { reqId: crypto.randomUUID() });
    const { count: pays } = await sb.from("payments").select("id", { count: "exact", head: true }).eq("mp_payment_id", pid);
    const { data: ev } = await sb.from("payment_events").select("detail").eq("mp_payment_id", pid).eq("ok", false).limit(1);
    return [r.status === 200 && pays === 0 && (ev?.[0]?.detail as any)?.erro === "pedido_inexistente", { webhook: r.status, pagamentos_criados: pays, registrado: (ev?.[0]?.detail as any)?.erro }];
  });
  await t(14, "Cliente incorreto", async () => {
    const lead = await mkLead(), other = await mkLead();
    const p = await order(lead);
    const st = await getPaymentStatus(ws, other.id, p.order_id, true);
    const det = await getPaymentDetails(ws, other.id, p.order_id);
    // cobrança de outro pedido apontando para este pedido: não confirma este pedido
    const pid = "teste_cruzado_" + crypto.randomUUID().slice(0, 8);
    await sb.from("gateway_test_payments").insert({ payment_id: pid, status: "approved", transaction_amount: 15, external_reference: p.order_id });
    await hook(pid, { reqId: crypto.randomUUID() });
    const o = await ord(p.order_id);
    await gw(p.payment_id, { status: "approved" });
    await hook(p.payment_id, { reqId: crypto.randomUUID() });
    const file = await getContentFile(ws, PHOTO.id, other.id);
    return [!st.ok && !det.ok && o?.status === "pendente" && !file.ok, { status_por_outro: (st as any).error, detalhes_por_outro: (det as any).error, pagamento_cruzado_liberou: o?.status !== "pendente", arquivo_para_outro: (file as any).error }];
  });
  await t(15, "Falha de comunicação com o gateway", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    await gw(p.payment_id, { status: "approved", fail: true });
    const r = await hook(p.payment_id, { reqId: crypto.randomUUID() });
    const f = await fin(p.payment_id), o = await ord(p.order_id);
    const st = await getPaymentStatus(ws, lead.id, p.order_id, true);
    (globalThis as any).__f15 = p;
    return [r.status === 500 && f?.financial_status === "PENDING" && o?.status === "pendente" && !!f?.last_error && st.ok && st.gateway_unavailable === "gateway_indisponivel",
      { webhook: r.status, financeiro: f?.financial_status, pedido: o?.status, erro_registrado: f?.last_error, ferramenta: st.ok ? st.gateway_unavailable : st }];
  });
  await t(16, "Reconsulta de pagamento", async () => {
    const p = (globalThis as any).__f15;
    await gw(p.payment_id, { fail: false });                  // gateway voltou; o aviso não chega de novo
    await sb.from("payments").update({ created_at: new Date(Date.now() - 10 * 60_000).toISOString(), last_checked_at: null }).eq("mp_payment_id", p.payment_id);
    const n = { c: 0 }; await reconcilePayments(() => n.c++, 15, [p.payment_id]);
    const f = await fin(p.payment_id), o = await ord(p.order_id), d = await deliv(p.order_id);
    const { count: ords } = await sb.from("orders").select("id", { count: "exact", head: true }).eq("lead_id", o ? (await sb.from("orders").select("lead_id").eq("id", p.order_id).single()).data!.lead_id : "");
    return [n.c === 1 && f?.financial_status === "APPROVED" && o?.status === "pago" && d.length === 1 && ords === 1, { reconsultados: n.c, financeiro: f?.financial_status, pedido: o?.status, entregas: d.length, pedidos: ords }];
  });
  await t(18, "Tentativa de entrega sem pagamento", async () => {
    const lead = await mkLead();
    const p = await order(lead);
    const r = await runDeliveries(ws, p.order_id, bot, lead);
    const d = await deliv(p.order_id);
    const file = await getContentFile(ws, PHOTO.id, lead.id);
    const direct = await applyGatewayPayment(ws, p.payment_id, { source: "test" }); // ainda pendente no gateway
    const o = await ord(p.order_id);
    const { data: log } = await sb.from("content_access_log").select("reason").eq("order_id", p.order_id).eq("ok", false).limit(1);
    return [r.ok === 0 && d.length === 0 && !file.ok && direct.ok && direct.financial_status === "PENDING" && o?.status === "pendente" && log?.[0]?.reason === "pedido_nao_pago",
      { enviados: r.ok, entregas: d.length, arquivo: (file as any).error, estado: o?.status, registrado: log?.[0]?.reason }];
  });
  R.sort((a, b) => a.n - b.n);
  return json({ passed: R.filter((r) => r.pass).length, total: R.length, results: R });
};

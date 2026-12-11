// Gabi AI — Fase 7: Delivery Engine.
// Orquestrador + Content Resolver + Storage Manager + adaptador de WhatsApp (o canal que já existe: extensão do Chrome via
// wa_outbox; Evolution API e Telegram pelos mesmos helpers de antes). Não há integração nova.
//
// Regras:
//  - Só entrega com pedido "pago" E pagamento APPROVED no backend, com o valor exato e o destinatário dono do pedido.
//  - A autorização nasce no banco (gatilho do pedido pago → fila em deliveries): não se perde entre o banco e o envio.
//  - Cada arquivo tem uma linha única (idempotency_key); a reserva é atômica (UPDATE condicional) e tem prazo (lease).
//  - Estados só avançam com prova: ACCEPTED (canal aceitou), SENT (WhatsApp/Telegram confirmou), DELIVERED/READ (confirmação do aparelho).
//  - Sem resposta do canal → UNKNOWN: nunca reenvia "no escuro"; investiga (extensão procura a marca na conversa) antes.
import { sb, tgCall, evo, logMsg, getBot, Bot, Lead } from "./engine.ts";
import { signFile } from "./catalog.ts";

export const MAX_ATTEMPTS = 5;
const LEASE_MS = 90_000;
const MB = 1024 * 1024;
type Provider = "ext" | "telegram" | "evolution";
type Kind = "PHOTO" | "VIDEO";
const LIMITS: Record<Provider, Record<Kind, number>> = {
  ext: { PHOTO: 16 * MB, VIDEO: 64 * MB }, evolution: { PHOTO: 16 * MB, VIDEO: 64 * MB }, telegram: { PHOTO: 5 * MB, VIDEO: 20 * MB },
};
const FORMATS: Record<Kind, RegExp> = { PHOTO: /^image\/(jpeg|jpg|png|webp|gif)$/i, VIDEO: /^video\/(mp4|3gpp|quicktime)$/i };
export const SAY = {
  SENT: "Prontinho! Seu conteúdo foi enviado por aqui. ❤️",
  PROCESSING: "Estou finalizando o envio pra você. Só um instante.",
  FAILED: "Tive um probleminha técnico no envio. Vou verificar isso pra você.",
};
/** Injeção de falhas — usada SOMENTE pela rota de testes (mesmo processo), para simular Storage/canal fora do ar e timeout. */
export const testFaults = new Map<string, "storage_down" | "provider_down" | "timeout">();

export const providerOf = (bot: Bot): Provider => (bot.platform === "telegram" ? "telegram" : bot.instance === "ext" ? "ext" : "evolution");
/** Marca invisível (16 caracteres de largura zero) que identifica a entrega dentro da conversa, para verificar sem reenviar. */
export function markerFor(deliveryId: string) {
  const z = ["\u200b", "\u200c", "\u200d", "\u2060"];
  return "\u2063" + deliveryId.replace(/-/g, "").slice(0, 8).split("").map((h) => { const v = parseInt(h, 16); return z[v >> 2] + z[v & 3]; }).join("");
}

// ============================================================ AUTORIZAÇÃO (pagamento validado no backend)
export type Auth = { ok: true; order: any; lead: Lead; bot: Bot } | { ok: false; reason: string };
export async function authorize(ws: string, orderId: string, expectedLeadId?: string): Promise<Auth> {
  const { data: o } = await sb.from("orders").select("id,lead_id,status,amount_cents,bump_cents,payment_id").eq("workspace_id", ws).eq("id", orderId).maybeSingle();
  if (!o) return { ok: false, reason: "pedido_inexistente" };
  if (expectedLeadId && o.lead_id !== expectedLeadId) return { ok: false, reason: "pedido_de_outro_cliente" };
  const byStatus: Record<string, string> = { pendente: "pedido_nao_pago", expirado: "pagamento_expirado", substituido: "pagamento_expirado", cancelado: "pagamento_cancelado",
    reembolsado: "pagamento_reembolsado", estorno: "pagamento_reembolsado", divergente: "valor_divergente" };
  if (o.status !== "pago") return { ok: false, reason: byStatus[o.status] || "pedido_nao_pago" };
  const { data: p } = await sb.from("payments").select("financial_status,amount_cents").eq("workspace_id", ws).eq("order_id", o.id).eq("mp_payment_id", String(o.payment_id || "")).maybeSingle();
  if (!p) return { ok: false, reason: "pagamento_nao_confirmado" };
  if (p.financial_status === "REFUNDED") return { ok: false, reason: "pagamento_reembolsado" };
  if (p.financial_status === "ERROR") return { ok: false, reason: "valor_divergente" };
  if (p.financial_status !== "APPROVED") return { ok: false, reason: "pagamento_nao_confirmado" };
  if (p.amount_cents !== o.amount_cents + (o.bump_cents || 0)) return { ok: false, reason: "valor_divergente" };
  const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", ws).eq("id", o.lead_id).maybeSingle();
  if (!lead) return { ok: false, reason: "cliente_invalido" };
  if (lead.blocked) return { ok: false, reason: "cliente_bloqueado" };
  const bot = lead.bot_id ? await getBot(lead.bot_id) : null;
  if (!bot) return { ok: false, reason: "canal_indisponivel" };
  return { ok: true, order: o, lead: lead as Lead, bot };
}

// ============================================================ CONTENT RESOLVER (somente o que foi comprado)
export type FileRow = { id: string; kind: Kind; name: string; storage_path: string | null; mime: string | null };
export async function resolveFiles(ws: string, orderId: string) {
  const { data: items } = await sb.from("order_items").select("content_id").eq("workspace_id", ws).eq("order_id", orderId).not("content_id", "is", null);
  const direct = [...new Set((items || []).map((i: any) => i.content_id as string))];
  const files = new Map<string, FileRow>();
  if (!direct.length) return files;
  const { data: rel } = await sb.from("content_pack_items").select("pack_id,item_id").eq("workspace_id", ws).in("pack_id", direct);
  const ids = new Set<string>(direct);
  for (const r of rel || []) ids.add(r.item_id);
  const { data: rows } = await sb.from("contents").select("id,kind,name,storage_path,mime").eq("workspace_id", ws).in("id", [...ids]);
  for (const r of (rows || []) as any[]) if (r.kind === "PHOTO" || r.kind === "VIDEO") files.set(r.id, r);
  return files;
}
/** Garante a fila (pedidos pagos antes desta fase). O gatilho do banco já faz isso para os novos. */
export async function ensureQueued(ws: string, orderId: string, leadId: string) {
  const files = await resolveFiles(ws, orderId);
  if (!files.size) return 0;
  const rows = [...files.keys()].map((cid) => ({ workspace_id: ws, order_id: orderId, lead_id: leadId, content_id: cid, state: "QUEUED", idempotency_key: `${ws}:${orderId}:${cid}` }));
  const { data } = await sb.from("deliveries").upsert(rows, { onConflict: "idempotency_key", ignoreDuplicates: true }).select("id");
  return (data || []).length;
}

// ============================================================ ESTADOS + TENTATIVAS
async function attemptStart(d: any, provider: Provider, kind?: string) {
  const { data } = await sb.from("delivery_attempts").insert({ workspace_id: d.workspace_id, delivery_id: d.id, order_id: d.order_id, lead_id: d.lead_id, content_id: d.content_id,
    content_type: kind || null, attempt: d.attempts, provider }).select("id,started_at").single();
  return data as { id: number; started_at: string };
}
async function attemptEnd(a: { id: number; started_at: string } | null, result: string, stateAfter: string, extra: { msgId?: string | null; error?: string | null } = {}) {
  if (!a) return;
  await sb.from("delivery_attempts").update({ finished_at: new Date().toISOString(), duration_ms: Date.now() - Date.parse(a.started_at), result, state_after: stateAfter,
    provider_message_id: extra.msgId || null, error: extra.error ? String(extra.error).slice(0, 300) : null }).eq("id", a.id);
}
const backoff = (attempt: number) => Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempt - 1)); // 30s, 1m, 2m, 4m, 8m… (teto 30 min)
/** Falha: transitória → RETRYING com backoff (até MAX_ATTEMPTS); permanente ou esgotada → FAILED + atendimento humano. */
async function failDelivery(d: any, kind: "transient" | "permanent", reason: string, a: any) {
  const final = kind === "permanent" || d.attempts >= MAX_ATTEMPTS;
  const state = final ? "FAILED" : "RETRYING";
  await sb.from("deliveries").update({ state, failure_kind: kind, last_error: reason.slice(0, 300), lease_until: null,
    next_attempt_at: final ? null : new Date(Date.now() + backoff(d.attempts)).toISOString() }).eq("id", d.id);
  await attemptEnd(a, "failed", state, { error: reason });
  if (final) {
    await sb.from("conversations").update({ attention: true }).eq("workspace_id", d.workspace_id).eq("lead_id", d.lead_id);
    await sb.from("agent_logs").insert({ workspace_id: d.workspace_id, lead_id: d.lead_id, action: "entrega_falhou", ok: false, detail: { order_id: d.order_id, content_id: d.content_id, motivo: reason, tentativas: d.attempts } });
  }
  return state;
}
export function classifyError(msg: string): { kind: "transient" | "permanent"; reason: string } {
  const m = String(msg || "").toLowerCase();
  if (/chat not found|bot was blocked|user is deactivated|invalid wid|wid error|not a whatsapp|número inválido|n[uú]mero inexistente|recipient/.test(m)) return { kind: "permanent", reason: "destinatario_invalido" };
  if (/too big|too large|file is too|entity too large|tamanho/.test(m)) return { kind: "permanent", reason: "arquivo_grande_demais" };
  if (/unsupported|wrong file|invalid file|formato/.test(m)) return { kind: "permanent", reason: "formato_nao_suportado" };
  return { kind: "transient", reason: m.includes("baixado") ? "erro_ao_ler_arquivo" : m.includes("timeout") ? "timeout" : "canal_indisponivel: " + m.slice(0, 120) };
}
const withTimeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("__timeout__")), ms))]);

// ============================================================ ENVIO DE UM ARQUIVO
async function processOne(ctx: { lead: Lead; bot: Bot; files: Map<string, FileRow> }, d0: any) {
  const provider = providerOf(ctx.bot);
  // reserva atômica: só um processo pega este arquivo (dois cliques, webhook repetido, tick e IA ao mesmo tempo)
  const { data: d } = await sb.from("deliveries").update({ state: "PROCESSING", attempts: d0.attempts + 1, provider, lease_until: new Date(Date.now() + LEASE_MS).toISOString() })
    .eq("id", d0.id).eq("state", d0.state).eq("attempts", d0.attempts).select("*").maybeSingle();
  if (!d) return "skipped";
  const f = ctx.files.get(d.content_id);
  const a = await attemptStart(d, provider, f?.kind);
  // Content Resolver: o arquivo tem que pertencer ao pedido
  if (!f) return failDelivery(d, "permanent", "arquivo_fora_do_pedido", a);
  // destinatário: o dono do pedido, no canal dele
  if (d.lead_id !== ctx.lead.id) return failDelivery(d, "permanent", "destinatario_nao_autorizado", a);
  // Storage Manager: existência, tamanho e formato antes de qualquer envio
  if (testFaults.get(d.id) === "storage_down") return failDelivery(d, "transient", "storage_indisponivel", a);
  if (!f.storage_path) return failDelivery(d, "permanent", "arquivo_inexistente", a);
  const { data: info, error: infoErr } = await sb.rpc("content_file_info", { p_path: f.storage_path });
  if (infoErr) return failDelivery(d, "transient", "storage_indisponivel", a);
  if (!info) return failDelivery(d, "permanent", "arquivo_inexistente", a);
  const mime = (info as any).mimetype || f.mime || "";
  if (!FORMATS[f.kind].test(mime)) return failDelivery(d, "permanent", "formato_nao_suportado", a);
  if (Number((info as any).size || 0) > LIMITS[provider][f.kind]) return failDelivery(d, "permanent", "arquivo_grande_demais", a);
  const s = await signFile(d.workspace_id, f.storage_path, { content_id: f.id, lead_id: d.lead_id, order_id: d.order_id, purpose: "delivery" });
  if (!s.ok) return failDelivery(d, s.error === "arquivo_ausente" ? "permanent" : "transient", s.error === "arquivo_ausente" ? "arquivo_inexistente" : "storage_indisponivel", a);
  const type = f.kind === "VIDEO" ? "video" : "foto";
  const fault = testFaults.get(d.id);
  try {
    if (provider === "ext") {
      // canal = extensão: a mensagem vai para a fila do WhatsApp Web do dono. Isso é "aceito", não "enviado".
      const marker = markerFor(d.id);
      const { data: ob, error } = await sb.from("wa_outbox").insert({ workspace_id: d.workspace_id, bot_id: ctx.bot.id, chat_id: ctx.lead.chat_id,
        payload: { media: [{ url: s.url, type }], caption: marker, deliveryId: d.id, presence: "nenhum" } }).select("id").single();
      if (error) throw new Error("fila: " + error.message);
      await sb.from("deliveries").update({ state: "ACCEPTED", outbox_id: ob.id, marker, accepted_at: new Date().toISOString(), lease_until: null }).eq("id", d.id);
      await attemptEnd(a, "accepted", "ACCEPTED");
      return "ACCEPTED";
    }
    if (provider === "telegram") {
      if (fault === "timeout") throw new Error("__timeout__");
      const r: any = await withTimeout(tgCall(ctx.bot, type === "video" ? "sendVideo" : "sendPhoto", { chat_id: ctx.lead.chat_id, [type === "video" ? "video" : "photo"]: s.url, protect_content: true }), 25_000);
      if (!r?.ok) { const c = classifyError(r?.description || "telegram"); return failDelivery(d, r?.error_code === 429 || r?.error_code >= 500 ? "transient" : c.kind, c.reason, a); }
      const msgId = `tg:${ctx.lead.chat_id}:${r.result?.message_id}`;
      await sb.from("deliveries").update({ state: "SENT", external_message_id: msgId, sent_at: new Date().toISOString(), lease_until: null }).eq("id", d.id);
      await attemptEnd(a, "sent", "SENT", { msgId });
      await logMsg(ctx.lead, "bot", `📎 ${f.name}`);
      return "SENT";
    }
    // Evolution API (integração existente: helper evo)
    if (fault === "provider_down") throw new Error("Evolution API indisponível (conexão recusada)");
    if (fault === "timeout") throw new Error("__timeout__");
    const r: any = await withTimeout(evo(d.workspace_id, `/message/sendMedia/${ctx.bot.instance}`, { number: ctx.lead.chat_id.replace(/@.*/, ""), mediatype: type === "video" ? "video" : "image", media: s.url }), 25_000);
    const id = r?.key?.id;
    if (!id) { const c = classifyError(JSON.stringify(r?.response?.message || r?.error || r || "").slice(0, 200)); return failDelivery(d, c.kind, c.reason, a); }
    // a Evolution só confirma o envio pelo aviso de status (messages.update); por enquanto é "aceito"
    await sb.from("deliveries").update({ state: "ACCEPTED", external_message_id: `evo:${id}`, accepted_at: new Date().toISOString(), lease_until: null }).eq("id", d.id);
    await attemptEnd(a, "accepted", "ACCEPTED", { msgId: `evo:${id}` });
    return "ACCEPTED";
  } catch (e) {
    const msg = (e as Error).message;
    if (msg === "__timeout__") {
      // sem resposta: pode ter saído. NÃO reenvia sem investigar.
      await sb.from("deliveries").update({ state: "UNKNOWN", last_error: "timeout_sem_confirmacao", lease_until: null }).eq("id", d.id);
      await attemptEnd(a, "unknown", "UNKNOWN", { error: "timeout" });
      return "UNKNOWN";
    }
    const c = classifyError(msg);
    return failDelivery(d, c.kind, c.reason, a);
  }
}

// ============================================================ RECUPERAÇÃO (reinício do servidor no meio do envio)
export async function recoverExpired(filter: { ws?: string; orderId?: string } = {}) {
  let q = sb.from("deliveries").select("*").eq("state", "PROCESSING").lt("lease_until", new Date().toISOString()).limit(100);
  if (filter.ws) q = q.eq("workspace_id", filter.ws);
  if (filter.orderId) q = q.eq("order_id", filter.orderId);
  const { data } = await q;
  let n = 0;
  for (const d of data || []) {
    // já tinha ido para a fila do WhatsApp? então foi aceito — não reenviar
    const { data: ob } = await sb.from("wa_outbox").select("id").eq("workspace_id", d.workspace_id).filter("payload->>deliveryId", "eq", d.id).limit(1);
    const { data: last } = await sb.from("delivery_attempts").select("id,started_at,provider").eq("delivery_id", d.id).is("finished_at", null).order("id", { ascending: false }).limit(1);
    let state: string, why: string;
    if (ob?.length) { state = "ACCEPTED"; why = "recuperado: já estava na fila do WhatsApp"; await sb.from("deliveries").update({ state, outbox_id: ob[0].id, lease_until: null }).eq("id", d.id).eq("state", "PROCESSING"); }
    else if (last?.length && last[0].provider !== "ext") { state = "UNKNOWN"; why = "reinício durante a chamada ao canal: investigar antes de reenviar"; await sb.from("deliveries").update({ state, last_error: why, lease_until: null }).eq("id", d.id).eq("state", "PROCESSING"); }
    else { state = "RETRYING"; why = "reinício antes do envio: seguro retomar"; await sb.from("deliveries").update({ state, last_error: why, lease_until: null, next_attempt_at: new Date().toISOString() }).eq("id", d.id).eq("state", "PROCESSING"); }
    if (last?.length) await attemptEnd({ id: last[0].id, started_at: last[0].started_at }, "interrupted", state, { error: why });
    n++;
  }
  return n;
}

// ============================================================ ORQUESTRADOR
export type DeliverySummary = { ok: boolean; reason?: string; order_id: string; order_state?: string; files: { content_id: string; name?: string; type?: string; state: string; reason?: string | null }[];
  counts: Record<string, number>; say?: string };
/** Entrega (ou continua a entrega) de um pedido. Seguro para chamar várias vezes ao mesmo tempo. */
export async function dispatchOrder(ws: string, orderId: string, opts: { onlyContentIds?: string[]; expectedLeadId?: string; source?: string } = {}): Promise<DeliverySummary> {
  const auth = await authorize(ws, orderId, opts.expectedLeadId);
  if (!auth.ok) {
    await sb.from("content_access_log").insert({ workspace_id: ws, order_id: orderId, lead_id: opts.expectedLeadId || null, purpose: "delivery", ok: false, reason: auth.reason });
    return { ok: false, reason: auth.reason, order_id: orderId, files: [], counts: {} };
  }
  await ensureQueued(ws, orderId, auth.lead.id);
  await recoverExpired({ ws, orderId });
  const files = await resolveFiles(ws, orderId);
  let q = sb.from("deliveries").select("*").eq("workspace_id", ws).eq("order_id", orderId).in("state", ["QUEUED", "RETRYING"]).order("created_at");
  if (opts.onlyContentIds?.length) q = q.in("content_id", opts.onlyContentIds);
  const { data: due } = await q;
  for (const d of due || []) {
    if (d.state === "RETRYING" && d.next_attempt_at && Date.parse(d.next_attempt_at) > Date.now()) continue; // respeita o backoff
    await processOne({ lead: auth.lead, bot: auth.bot, files }, d);
  }
  return summary(ws, orderId, files);
}
export async function summary(ws: string, orderId: string, files?: Map<string, FileRow>): Promise<DeliverySummary> {
  files = files || await resolveFiles(ws, orderId);
  const { data: rows } = await sb.from("deliveries").select("content_id,state,last_error").eq("workspace_id", ws).eq("order_id", orderId).order("created_at");
  const { data: g } = await sb.from("gabi_orders").select("order_state").eq("workspace_id", ws).eq("order_id", orderId).maybeSingle();
  const counts: Record<string, number> = {};
  for (const r of rows || []) counts[r.state] = (counts[r.state] || 0) + 1;
  const st = g?.order_state;
  const say = st === "DELIVERED" || st === "SENT" ? SAY.SENT : st === "DELIVERING" ? SAY.PROCESSING : st === "DELIVERY_FAILED" || st === "PARTIALLY_DELIVERED" ? SAY.FAILED : undefined;
  return { ok: true, order_id: orderId, order_state: st, counts, say,
    files: (rows || []).map((r) => ({ content_id: "c:" + r.content_id, name: files!.get(r.content_id)?.name, type: files!.get(r.content_id)?.kind, state: r.state, reason: r.state === "FAILED" || r.state === "RETRYING" ? r.last_error : undefined })) };
}

// ============================================================ CONFIRMAÇÕES DO CANAL
/** Extensão confirmou (ou não) o envio de um item da fila. ok = o WhatsApp aceitou no servidor (WA-JS espera a confirmação). */
export async function onExtAck(bot: Bot, outboxId: number, r: { ok: boolean; msgId?: string | null; error?: string | null; verified?: boolean | null }) {
  const { data: ob } = await sb.from("wa_outbox").select("payload").eq("id", outboxId).eq("bot_id", bot.id).maybeSingle();
  const deliveryId = ob?.payload?.deliveryId || ob?.payload?.verify?.deliveryId;
  if (!deliveryId) return;
  const { data: d } = await sb.from("deliveries").select("*").eq("id", deliveryId).maybeSingle();
  if (!d || ["SENT", "DELIVERED", "READ", "FAILED"].includes(d.state)) return; // confirmações repetidas não mudam nada
  const { data: last } = await sb.from("delivery_attempts").select("id,started_at").eq("delivery_id", d.id).order("id", { ascending: false }).limit(1);
  const a = last?.[0] ? { id: last[0].id, started_at: last[0].started_at } : null;
  if (ob?.payload?.verify) {
    // resultado da investigação de um envio sem resposta
    if (r.ok && r.msgId) {
      await sb.from("deliveries").update({ state: "SENT", external_message_id: `wa:${String(r.msgId).slice(0, 120)}`, sent_at: new Date().toISOString(), lease_until: null }).eq("id", d.id);
      await sb.from("delivery_attempts").insert({ workspace_id: d.workspace_id, delivery_id: d.id, order_id: d.order_id, lead_id: d.lead_id, content_id: d.content_id, attempt: d.attempts, provider: "ext", finished_at: new Date().toISOString(), result: "verified", state_after: "SENT", provider_message_id: `wa:${r.msgId}` });
    } else if (r.ok) {
      // procurou na conversa e não achou: seguro reenviar
      await sb.from("deliveries").update({ state: "RETRYING", next_attempt_at: new Date().toISOString(), last_error: "nao_encontrado_na_conversa", lease_until: null }).eq("id", d.id);
      await sb.from("delivery_attempts").insert({ workspace_id: d.workspace_id, delivery_id: d.id, order_id: d.order_id, lead_id: d.lead_id, content_id: d.content_id, attempt: d.attempts, provider: "ext", finished_at: new Date().toISOString(), result: "not_found", state_after: "RETRYING" });
    }
    return;
  }
  if (r.ok) {
    const msgId = r.msgId ? `wa:${String(r.msgId).slice(0, 120)}` : null;
    await sb.from("deliveries").update({ state: "SENT", external_message_id: msgId, sent_at: new Date().toISOString(), lease_until: null, last_error: null }).eq("id", d.id);
    await sb.from("delivery_attempts").insert({ workspace_id: d.workspace_id, delivery_id: d.id, order_id: d.order_id, lead_id: d.lead_id, content_id: d.content_id, attempt: d.attempts, provider: "ext", finished_at: new Date().toISOString(), result: "sent", state_after: "SENT", provider_message_id: msgId });
    const { data: lead } = await sb.from("leads").select("*").eq("id", d.lead_id).maybeSingle();
    if (lead) await logMsg(lead as Lead, "bot", "📎 conteúdo enviado");
  } else {
    const c = classifyError(r.error || "falha");
    await failDelivery(d, c.kind, c.reason, a);
  }
}
/** Confirmações de entrega/leitura do WhatsApp (ack 2 = entregue no aparelho, 3/4 = lido/reproduzido). */
export async function onMessageAck(ws: string, msgIds: string[], ack: number, prefix = "wa:") {
  const ids = msgIds.map((m) => prefix + String(m).slice(0, 120));
  if (!ids.length || ack < 2) return 0;
  const now = new Date().toISOString();
  if (ack >= 3) {
    const { data } = await sb.from("deliveries").update({ state: "READ", read_at: now }).eq("workspace_id", ws).in("external_message_id", ids).in("state", ["ACCEPTED", "SENT", "DELIVERED"]).select("id");
    return (data || []).length;
  }
  const { data } = await sb.from("deliveries").update({ state: "DELIVERED", delivered_at: now }).eq("workspace_id", ws).in("external_message_id", ids).in("state", ["ACCEPTED", "SENT"]).select("id");
  return (data || []).length;
}
/** Evolution: status das mensagens (messages.update). SERVER_ACK = enviado; DELIVERY_ACK = entregue; READ/PLAYED = lido. */
export async function onEvolutionStatus(ws: string, keyId: string, status: string) {
  const s = String(status || "").toUpperCase();
  if (s === "SERVER_ACK") {
    await sb.from("deliveries").update({ state: "SENT", sent_at: new Date().toISOString() }).eq("workspace_id", ws).eq("external_message_id", `evo:${keyId}`).in("state", ["ACCEPTED", "UNKNOWN"]);
  } else if (s === "DELIVERY_ACK") await onMessageAck(ws, [keyId], 2, "evo:");
  else if (s === "READ" || s === "PLAYED") await onMessageAck(ws, [keyId], 3, "evo:");
}

// ============================================================ VARREDURA (tick a cada minuto)
export async function sweepDeliveries(count: (k: string) => void) {
  const rec = await recoverExpired();
  if (rec) count("entrega_recuperada");
  const { data } = await sb.from("deliveries").select("workspace_id,order_id").in("state", ["QUEUED", "RETRYING"])
    .or(`next_attempt_at.is.null,next_attempt_at.lte.${new Date().toISOString()}`).order("updated_at").limit(40);
  const seen = new Set<string>();
  for (const d of data || []) {
    const k = d.workspace_id + "|" + d.order_id; if (seen.has(k) || seen.size >= 10) continue; seen.add(k);
    const r = await dispatchOrder(d.workspace_id, d.order_id, { source: "tick" });
    if (!r.ok && ["pagamento_reembolsado", "pagamento_cancelado", "valor_divergente", "pagamento_expirado", "pedido_inexistente"].includes(r.reason || "")) {
      // pagamento não vale mais: o que estava na fila não sai
      await sb.from("deliveries").update({ state: "FAILED", failure_kind: "permanent", last_error: r.reason }).eq("workspace_id", d.workspace_id).eq("order_id", d.order_id).in("state", ["QUEUED", "RETRYING"]);
    } else if (!r.ok) {
      // ainda sem autorização (ex.: pago à mão sem pagamento oficial): aguarda sem travar a fila dos outros pedidos (Fase 8)
      await sb.from("deliveries").update({ next_attempt_at: new Date(Date.now() + 30 * 60_000).toISOString(), last_error: r.reason || "aguardando_autorizacao" })
        .eq("workspace_id", d.workspace_id).eq("order_id", d.order_id).in("state", ["QUEUED", "RETRYING"]);
    }
    count("entrega_processada");
  }
}

// ============================================================ PEDIDOS DO CLIENTE (ferramentas da Gabi)
/** Pedido do cliente: só o próprio cliente consulta/pede reenvio. */
export async function retryDelivery(ws: string, leadId: string, orderId: string, opts: { contentId?: string; reportedMissing?: boolean } = {}) {
  const auth = await authorize(ws, orderId, leadId);
  if (!auth.ok) return { ok: false as const, error: auth.reason };
  let q = sb.from("deliveries").select("*").eq("workspace_id", ws).eq("order_id", orderId);
  if (opts.contentId) q = q.eq("content_id", opts.contentId.replace(/^c:/, ""));
  const { data: rows } = await q;
  if (!rows?.length) return { ok: false as const, error: opts.contentId ? "arquivo_fora_do_pedido" : "pedido_sem_arquivos" };
  const actions: { content_id: string; action: string }[] = [];
  for (const d of rows) {
    let action = "nada";
    if (d.state === "FAILED" && d.last_error !== "pagamento_revertido") {
      await sb.from("deliveries").update({ state: "RETRYING", attempts: 0, next_attempt_at: new Date().toISOString(), failure_kind: null }).eq("id", d.id).eq("state", "FAILED");
      action = "reenviando_falha";
    } else if (d.state === "UNKNOWN") {
      if (opts.reportedMissing) { await sb.from("deliveries").update({ state: "RETRYING", next_attempt_at: new Date().toISOString() }).eq("id", d.id).eq("state", "UNKNOWN"); action = "reenviando_sem_confirmacao"; }
      else action = "verificando";
    } else if (d.state === "SENT" && opts.reportedMissing) {
      // enviado mas sem confirmação no aparelho e o cliente diz que não recebeu: 1 reenvio controlado, depois de 2 min
      if (d.resend_count >= 1) action = "reenvio_ja_feito";
      else if (d.sent_at && Date.now() - Date.parse(d.sent_at) < 120_000) action = "aguarde";
      else { const { data: ok } = await sb.from("deliveries").update({ state: "QUEUED", resend_count: d.resend_count + 1 }).eq("id", d.id).eq("state", "SENT").eq("resend_count", d.resend_count).select("id"); action = ok?.length ? "reenviando_a_pedido" : "nada"; }
    } else if (d.state === "SENT") action = "ja_enviado";
    else if (d.state === "DELIVERED" || d.state === "READ") action = "entrega_confirmada";
    else if (["QUEUED", "PROCESSING", "ACCEPTED", "RETRYING"].includes(d.state)) action = "em_andamento";
    actions.push({ content_id: "c:" + d.content_id, action });
  }
  const r = await dispatchOrder(ws, orderId, { expectedLeadId: leadId, source: "retry" });
  return { ok: true as const, actions, delivery: r };
}

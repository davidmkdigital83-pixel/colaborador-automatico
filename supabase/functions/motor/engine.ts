// =====================================================================
// Colaborador Automático — motor dos bots (núcleo compartilhado)
// Roda nas Edge Functions do Supabase com a chave de serviço (nunca no navegador)
// =====================================================================
import { stripEmoji } from "./identity.ts";
import { confirmCallForOrder } from "./calls.ts";
import { newTrace, writeTrace } from "./trace.ts";
import { createClient, SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { searchContent, asPriceItem, inventoryLines, nextPreview, saveOrderItems, prepareDeliveries, runDeliveries, agentLog, getMemory, saveMemory } from "./content.ts";
import { validateCharge } from "./pricing.ts";
import { orchestrate } from "./brain.ts";

export const SB_URL = Deno.env.get("SUPABASE_URL")!;
export const FN_URL = `${SB_URL}/functions/v1/motor`;
export const sb: SupabaseClient = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...CORS } });
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};
export const rid = (p: string) => `${p}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
export const brl = (c: number) => (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const unitMs = (u: string) => (u === "dia" ? DAY : u === "hora" ? HOUR : MIN);
const PERIOD_DAYS: Record<string, number> = { week: 7, month: 30, quarter: 90, year: 365, lifetime: 36500, once: 36500 };

// ---------------------------------------------------------------- tipos
export type Btn = { label: string; data?: string; url?: string };
export type Out = { presence?: string; waited?: number; text?: string; buttons?: Btn[]; media?: { url: string; type: string }[]; photoBase64?: string; caption?: string };
export type Bot = { id: string; workspace_id: string; agent_id: string; platform: "telegram" | "whatsapp"; username?: string; instance?: string; token?: string; webhook_secret?: string };
export type Lead = { id: string; workspace_id: string; agent_id: string; name: string; chat_id: string; bot_id: string; platform: string; source?: string; link_id?: string };

// ---------------------------------------------------------------- formatação
const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function toTelegramHtml(s: string) {
  let h = escHtml(s || "");
  h = h.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/__(.+?)__/g, "<u>$1</u>").replace(/\*(.+?)\*/g, "<i>$1</i>")
    .replace(/\[(.+?)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  return h;
}
export function toWhatsApp(s: string) {
  return (s || "").replace(/\*\*(.+?)\*\*/g, "\u0001$1\u0001").replace(/__(.+?)__/g, "$1").replace(/(^|[^*])\*([^*]+?)\*(?!\*)/g, "$1_$2_").replace(/\u0001/g, "*")
    .replace(/\[(.+?)\]\((https?:\/\/[^\s)]+)\)/g, "$1: $2");
}
export const fill = (s: string, lead: { name?: string }, extra: Record<string, string> = {}) => {
  let o = (s || "").replace(/\{nome\}/g, lead.name || "").replace(/\{primeiro_nome\}/g, (lead.name || "").split(" ")[0]);
  for (const [k, v] of Object.entries(extra)) o = o.replaceAll(`{${k}}`, v);
  return o;
};

// ---------------------------------------------------------------- dados
export async function getBot(botId: string): Promise<Bot | null> {
  const { data } = await sb.from("bots").select("*, bot_tokens(token, webhook_secret)").eq("id", botId).maybeSingle();
  if (!data) return null;
  const t = Array.isArray(data.bot_tokens) ? data.bot_tokens[0] : data.bot_tokens;
  return { ...data, token: t?.token, webhook_secret: t?.webhook_secret } as Bot;
}
export async function getAgent(ws: string, agentId: string) {
  const [{ data: agent }, { data: products }] = await Promise.all([
    sb.from("agents").select("*").eq("workspace_id", ws).eq("id", agentId).maybeSingle(),
    sb.from("products").select("*").eq("workspace_id", ws).eq("agent_id", agentId),
  ]);
  return { agent, products: (products || []).filter((p) => p.status !== "rascunho") as any[] };
}
export async function secrets(ws: string) {
  const { data } = await sb.from("workspace_secrets").select("*").eq("workspace_id", ws).maybeSingle();
  return data || {};
}
export async function getSession(lead: Lead) {
  const { data } = await sb.from("sessions").select("data").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).maybeSingle();
  return (data?.data || {}) as any;
}
export async function setSession(lead: Lead, data: any) {
  await sb.from("sessions").upsert({ workspace_id: lead.workspace_id, lead_id: lead.id, data, updated_at: new Date().toISOString() });
}
export async function mediaUrls(ws: string, ids: string[] = []) {
  if (!ids?.length) return [];
  const { data } = await sb.from("media").select("id,url,type").eq("workspace_id", ws).in("id", ids);
  return (data || []).filter((m) => m.url).map((m) => ({ url: m.url as string, type: m.type as string }));
}

// ---------------------------------------------------------------- envio: Telegram
async function tg(bot: Bot, method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${bot.token}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.error("telegram", method, j.description);
  return j;
}
export const tgCall = tg;
function tgKeyboard(buttons?: Btn[]) {
  if (!buttons?.length) return undefined;
  return { inline_keyboard: buttons.map((b) => [b.url ? { text: b.label, url: b.url } : { text: b.label, callback_data: (b.data || "x").slice(0, 64) }]) };
}
async function tgSend(bot: Bot, chat: string, out: Out) {
  const media = out.media || [];
  if (out.photoBase64) {
    const fd = new FormData();
    fd.append("chat_id", chat);
    fd.append("photo", new Blob([Uint8Array.from(atob(out.photoBase64), (c) => c.charCodeAt(0))], { type: "image/png" }), "pix.png");
    if (out.caption) { fd.append("caption", toTelegramHtml(out.caption)); fd.append("parse_mode", "HTML"); }
    await fetch(`https://api.telegram.org/bot${bot.token}/sendPhoto`, { method: "POST", body: fd });
  }
  if (media.length > 1) {
    await tg(bot, "sendMediaGroup", { chat_id: chat, media: media.slice(0, 10).map((m) => ({ type: m.type === "video" ? "video" : m.type === "audio" ? "audio" : m.type === "foto" || m.type === "gif" ? "photo" : "document", media: m.url })) });
  } else if (media.length === 1 && out.text && out.text.length <= 1000) {
    const m = media[0]; const method = m.type === "video" ? "sendVideo" : m.type === "audio" ? "sendAudio" : m.type === "gif" ? "sendAnimation" : m.type === "foto" ? "sendPhoto" : "sendDocument";
    const key = method.replace("send", "").toLowerCase();
    return tg(bot, method, { chat_id: chat, [key]: m.url, caption: toTelegramHtml(out.text), parse_mode: "HTML", reply_markup: tgKeyboard(out.buttons) });
  } else if (media.length === 1) {
    const m = media[0]; const method = m.type === "video" ? "sendVideo" : m.type === "foto" ? "sendPhoto" : "sendDocument";
    await tg(bot, method, { chat_id: chat, [method.replace("send", "").toLowerCase()]: m.url });
  }
  if (out.text) return tg(bot, "sendMessage", { chat_id: chat, text: toTelegramHtml(out.text), parse_mode: "HTML", disable_web_page_preview: false, reply_markup: tgKeyboard(out.buttons) });
}

// ---------------------------------------------------------------- envio: WhatsApp (Evolution API, não oficial)
export async function evo(ws: string, path: string, body?: unknown, method = "POST") {
  const s = await secrets(ws);
  if (!s.evolution_url || !s.evolution_key) throw new Error("Evolution API não configurada em Integrações");
  const r = await fetch(`${s.evolution_url}${path}`, { method, headers: { "Content-Type": "application/json", apikey: s.evolution_key }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j: any; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  if (!r.ok) console.error("evolution", path, r.status, t.slice(0, 300));
  return j;
}
async function waText(out: Out, lead?: Lead) {
  let text = out.text ? toWhatsApp(out.text) : "";
  const opts = (out.buttons || []).filter((b) => b.data || b.url);
  if (opts.length) {
    text += "\n\n" + opts.map((b, i) => (b.url ? `🔗 ${b.label}: ${b.url}` : `*${i + 1}* — ${b.label}`)).join("\n");
    if (opts.some((b) => b.data)) text += "\n\n_Responda com o número da opção._";
    if (lead) { const s = await getSession(lead); s.options = opts.map((b) => b.data || null); await setSession(lead, s); }
  }
  return text;
}
// WhatsApp direto (extensão do Chrome no WhatsApp Web): grava na fila, a extensão busca e envia
async function extSend(bot: Bot, chat: string, out: Out, lead?: Lead) {
  const text = await waText(out, lead);
  await sb.from("wa_outbox").insert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: chat,
    payload: { text, media: out.media || [], photoBase64: out.photoBase64 || null, caption: out.caption ? toWhatsApp(out.caption) : null, presence: (out as any).presence || "digitando", waited: out.waited || undefined } });
}
async function waSend(bot: Bot, chat: string, out: Out, lead?: Lead) {
  if (bot.instance === "ext") return extSend(bot, chat, out, lead);
  const number = chat.replace(/@.*/, "");
  if (out.photoBase64) await evo(bot.workspace_id, `/message/sendMedia/${bot.instance}`, { number, mediatype: "image", mimetype: "image/png", media: out.photoBase64, fileName: "pix.png", caption: out.caption ? toWhatsApp(out.caption) : undefined });
  for (const m of out.media || []) {
    await evo(bot.workspace_id, `/message/sendMedia/${bot.instance}`, { number, mediatype: m.type === "video" ? "video" : m.type === "foto" || m.type === "gif" ? "image" : m.type === "audio" ? "audio" : "document", media: m.url });
  }
  const text = await waText(out, lead);
  if (text) await evo(bot.workspace_id, `/message/sendText/${bot.instance}`, { number, text });
}

// texto simples para grupo/contato no WhatsApp (Evolution ou extensão)
export async function waRaw(bot: Bot, chat: string, text: string) {
  if (bot.instance === "ext") return extSend(bot, chat, { text });
  return evo(bot.workspace_id, `/message/sendText/${bot.instance}`, { number: chat, text });
}

// ---------------------------------------------------------------- envio genérico + registro da conversa
const presenceCache = new Map<string, { v: string; at: number }>();
async function presenceFor(bot: Bot) {
  const c = presenceCache.get(bot.id);
  if (c && Date.now() - c.at < 60_000) return c.v;
  const { data } = await sb.from("agents").select("ai").eq("workspace_id", bot.workspace_id).eq("id", bot.agent_id || "").maybeSingle();
  const v = data?.ai?.presence || "digitando";
  presenceCache.set(bot.id, { v, at: Date.now() });
  return v;
}
export async function send(bot: Bot, lead: Lead, out: Out, author: "bot" | "humano" = "bot") {
  try {
    const presence = author === "bot" && (out.text || out.caption) ? await presenceFor(bot) : "nenhum";
    if (bot.platform === "telegram") {
      if (presence !== "nenhum") { // mostra "digitando…" ou "gravando áudio…" pelo tempo de uma pessoa
        await tg(bot, "sendChatAction", { chat_id: lead.chat_id, action: presence === "gravando" ? "record_voice" : "typing" });
        // o tempo que a pessoa já esperou (juntando mensagens + IA) é descontado do "digitando"
        await new Promise((r) => setTimeout(r, Math.max(300, Math.min(3500, 600 + String(out.text || out.caption || "").length * 22) - (out.waited || 0))));
      }
      await tgSend(bot, lead.chat_id, out);
    } else await waSend(bot, lead.chat_id, { ...out, presence } as Out, lead);
  } catch (e) { console.error("send", e); }
  const txt = [out.caption, out.text, ...(out.buttons || []).map((b) => `[${b.label}]`)].filter(Boolean).join("\n");
  if (txt) await logMsg(lead, author, txt);
}
/** Aviso para o DONO no próprio WhatsApp ("mensagem para mim" do número conectado). Só WhatsApp pela extensão. */
export async function notifyOwner(bot: Bot | null, text: string) {
  try {
    if (!bot || bot.platform !== "whatsapp" || (bot as any).instance !== "ext") return;
    const { data: ag } = await sb.from("agents").select("ai").eq("workspace_id", bot.workspace_id).eq("id", bot.agent_id || "").maybeSingle();
    if (ag?.ai?.notifyOwner === false) return;
    const num = String(ag?.ai?.notifyPhone || (bot as any).username || "").replace(/\D/g, "");
    if (num.length < 10) return;
    await sb.from("wa_outbox").insert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: `${num}@c.us`, payload: { text, presence: "nenhum", owner: true } });
  } catch (e) { console.error("aviso ao dono", e); }
}
export async function conversation(lead: Lead) {
  const { data } = await sb.from("conversations").upsert(
    { workspace_id: lead.workspace_id, lead_id: lead.id, agent_id: lead.agent_id, bot_id: lead.bot_id, lead_name: lead.name, updated_at: new Date().toISOString() },
    { onConflict: "workspace_id,lead_id" }).select().single();
  return data;
}
export async function logMsg(lead: Lead, author: string, text: string, extId?: string | null, type = "text") {
  const c = await conversation(lead);
  if (c) {
    const { error } = await sb.from("messages").insert({ workspace_id: lead.workspace_id, conversation_id: c.id, author, text: text.slice(0, 4000),
      external_message_id: extId || null, message_type: type });
    if (error?.code === "23505") return "dup" as const; // webhook repetido: mensagem já registrada
    await sb.from("conversations").update({ last_message_at: new Date().toISOString() }).eq("id", c.id);
  }
  return c;
}

// ---------------------------------------------------------------- leads
export async function upsertLead(bot: Bot, chatId: string, name: string, username?: string, startPayload?: string): Promise<Lead> {
  const { data: existing } = await sb.from("leads").select("*").eq("workspace_id", bot.workspace_id).eq("bot_id", bot.id).eq("chat_id", chatId).maybeSingle();
  if (existing) {
    await sb.from("leads").update({ last_seen: new Date().toISOString(), name: existing.name || name }).eq("workspace_id", bot.workspace_id).eq("id", existing.id);
    return existing as Lead;
  }
  let source = "organic", link_id: string | null = null;
  if (startPayload?.startsWith("trk_")) {
    const { data: link } = await sb.from("tracking_links").select("id,source").eq("workspace_id", bot.workspace_id).eq("code", startPayload).maybeSingle();
    if (link) { source = link.source; link_id = link.id; }
  }
  const lead = { workspace_id: bot.workspace_id, id: rid("ld"), agent_id: bot.agent_id, name: name || "Cliente", chat_id: chatId, bot_id: bot.id, platform: bot.platform,
    username, source, link_id, saw_offer: false, started_at: new Date().toISOString(), origin: "bot" };
  const { error } = await sb.from("leads").insert(lead);
  if (error?.code === "23505") {
    // primeira mensagem chegou duas vezes ao mesmo tempo: usa o contato que ficou gravado (nunca um id que não existe)
    const { data: again } = await sb.from("leads").select("*").eq("workspace_id", bot.workspace_id).eq("bot_id", bot.id).eq("chat_id", chatId).maybeSingle();
    if (again) return again as Lead;
  }
  return lead as unknown as Lead;
}

// ---------------------------------------------------------------- fila
export async function schedule(ws: string, kind: string, runAt: Date, payload: unknown) {
  await sb.from("jobs").insert({ workspace_id: ws, kind, run_at: runAt.toISOString(), payload });
}
export async function cancelJobs(ws: string, kind: string, key: string, value: string) {
  await sb.from("jobs").update({ status: "cancelado" }).eq("workspace_id", ws).eq("kind", kind).eq("status", "pendente").eq(`payload->>${key}`, value);
}

// ---------------------------------------------------------------- produtos
export const productButtons = (products: any[], discount = 0, filter?: (p: any) => boolean) =>
  products.filter((p) => !filter || filter(p)).map((p) => ({ label: `${p.name} — ${brl(Math.round(p.price_cents * (1 - discount / 100)))}`, data: `p:${p.id}:${discount}` }));
function openingButtons(agent: any, products: any[]): Btn[] {
  const btns = agent.flow?.abertura?.buttons || [];
  if (!btns.length) return productButtons(products, 0, (p) => p.kind === "plan");
  return btns.map((b: any) => (b.type === "url" ? { label: b.label, url: b.ref } : { label: b.label, data: `p:${b.ref}:0` }))
    .filter((b: Btn) => b.url || products.some((p) => b.data!.split(":")[1] === p.id));
}

// ---------------------------------------------------------------- fluxo: /start
export async function onStart(bot: Bot, lead: Lead, firstText = "") {
  if ((lead as any).blocked) return;
  const { agent, products } = await getAgent(bot.workspace_id, bot.agent_id);
  if (!agent) return send(bot, lead, { text: "Este bot ainda não está configurado. Volte em breve! 🙂" });
  if (agent.status && agent.status !== "ativo") return send(bot, lead, { text: "No momento não estamos atendendo por aqui. Volte em breve!" });
  await setSession(lead, {});
  if (agent.mode === "ia") {
    const ai = agent.ai || {};
    await sb.from("conversations").update({ handler: "ia" }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).neq("handler", "humano");
    // primeira mensagem com conteúdo (ex.: "quero o pack", "tenho 16 anos"): a IA lê e responde a ela, sem saudação fixa
    const t = firstText.trim();
    const trivial = !t || t.startsWith("/start") || /^(oi+|ol[aá]+|opa|e a[ií]|eai|oie+|bom dia|boa tarde|boa noite|hey|hi|hello)[\s!.,?😊🙂👋]*$/i.test(t);
    if (!trivial) return onAiText(bot, lead, t);
    const tr = newTrace(), now = Date.now();
    const first = fill(ai.first || "Oi! Tudo bem?", lead);
    await send(bot, lead, { text: ai.noEmoji ? stripEmoji(first) || "oii, tudo bem?" : first });
    await writeTrace({ trace: tr, ws: lead.workspace_id, leadId: lead.id, botId: bot.id, channel: bot.platform, started: now, startedIso: new Date(now).toISOString(),
      intents: ["GREETING"], state: "GREETING", action: "CONTINUE_CONVERSATION", replies: 1, outcome: "saudacao_inicial" });
    return;
  }
  const ab = agent.flow?.abertura || {};
  await send(bot, lead, { text: fill(ab.text || "Olá {primeiro_nome}! Escolha uma opção 👇", lead), media: await mediaUrls(bot.workspace_id, ab.media), buttons: openingButtons(agent, products) });
  // lembretes para quem não escolheu
  const lb = agent.flow?.lembrete;
  if (lb?.enabled !== false && lb?.sends?.length) {
    await cancelJobs(lead.workspace_id, "lembrete", "leadId", lead.id);
    let t = Date.now();
    for (let i = 0; i < lb.sends.length; i++) { t += (lb.sends[i].delay || 1) * unitMs(lb.sends[i].unit); await schedule(lead.workspace_id, "lembrete", new Date(t), { leadId: lead.id, botId: bot.id, idx: i }); }
  }
}

// ---------------------------------------------------------------- fluxo: escolheu um produto
export async function onProduct(bot: Bot, lead: Lead, productId: string, discount = 0, extra: any = {}) {
  const { agent, products } = await getAgent(bot.workspace_id, bot.agent_id);
  const p = products.find((x) => x.id === productId);
  if (!agent || !p) return send(bot, lead, { text: "Esse produto não está mais disponível." });
  await cancelJobs(lead.workspace_id, "lembrete", "leadId", lead.id);
  await sb.from("leads").update({ saw_offer: true }).eq("workspace_id", lead.workspace_id).eq("id", lead.id);
  const s = await getSession(lead);
  s.pending = { productId, discount, bumps: [], idx: 0, via: extra.via || "direta" };
  await setSession(lead, s);
  return nextBump(bot, lead, agent, products, s);
}
async function nextBump(bot: Bot, lead: Lead, agent: any, products: any[], s: any) {
  const bump = agent.flow?.bump || {};
  const item = products.find((x) => x.id === s.pending.productId);
  const trig = bump.trigger || "qualquer";
  const okTrig = trig === "qualquer" || (trig === "planos" && item?.kind === "plan") || (trig === "packs" && item?.kind === "pack");
  const offers = bump.enabled !== false && okTrig && agent.mode !== "ia" ? (bump.offers || []).filter((o: any) => o.packId !== s.pending.productId && products.some((p) => p.id === o.packId)) : [];
  while (s.pending.idx < offers.length) {
    const o = offers[s.pending.idx];
    const pk = products.find((p) => p.id === o.packId);
    await setSession(lead, s);
    return send(bot, lead, { text: fill(o.text || "Quer levar também?", lead), buttons: [{ label: `✅ Sim, adicionar (+${brl(pk.price_cents)})`, data: `b:1:${pk.id}` }, { label: "Não, obrigado", data: "b:0" }] });
  }
  return createPix(bot, lead, agent, products, s);
}
export async function onBump(bot: Bot, lead: Lead, yes: boolean, packId?: string) {
  const { agent, products } = await getAgent(bot.workspace_id, bot.agent_id);
  const s = await getSession(lead);
  if (!s.pending) return send(bot, lead, { text: "Escolha um produto primeiro 👇", buttons: productButtons(products) });
  if (yes && packId) s.pending.bumps.push(packId);
  s.pending.idx++;
  return nextBump(bot, lead, agent, products, s);
}

// ---------------------------------------------------------------- Pix (Mercado Pago)
export async function createPix(bot: Bot, lead: Lead, agent: any, products: any[], s: any, opts: { recovery?: number; queue?: Out[] } = {}): Promise<{ orderId?: string; total?: number; error?: string }> {
  const c = s.pending.custom as { items: string[]; amount: number; description?: string; resolved?: { id: string; name: string; kind: string; price_cents: number }[] } | undefined;
  const list = c ? (c.resolved?.length ? c.resolved : c.items.map((id) => products.find((p) => p.id === id)).filter(Boolean)) : [];
  const item = c ? list[0] || null : products.find((x) => x.id === s.pending.productId);
  const bumps = c ? [] : (s.pending.bumps || []).map((id: string) => products.find((p) => p.id === id)).filter(Boolean);
  const base = c ? c.amount : Math.round(item.price_cents * (1 - (s.pending.discount || 0) / 100));
  const total = c ? c.amount : base + bumps.reduce((t: number, b: any) => t + b.price_cents, 0);
  const desc = c ? (c.description || list.map((p: any) => p.name).join(" + ") || "Pedido") : [item.name, ...bumps.map((b: any) => b.name)].join(" + ");
  const listTotal = c ? list.reduce((t: number, p: any) => t + p.price_cents, 0) : 0;
  // substitui um Pix anterior ainda não pago desta conversa
  if (s.lastOrder) {
    const { data: prev } = await sb.from("orders").select("id,status").eq("workspace_id", lead.workspace_id).eq("id", s.lastOrder).maybeSingle();
    if (prev?.status === "pendente") {
      await sb.from("orders").update({ status: "substituido" }).eq("workspace_id", lead.workspace_id).eq("id", prev.id);
      await cancelJobs(lead.workspace_id, "recuperacao", "orderId", prev.id);
    }
  }
  const sec = await secrets(lead.workspace_id);
  if (!sec.mp_access_token && !/^000\d+@/.test(lead.chat_id)) {
    await sb.from("conversations").update({ attention: true }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id);
    if (opts.queue) return { error: "pagamentos_nao_configurados" };
    await send(bot, lead, { text: "Estamos finalizando a configuração dos pagamentos. Um atendente vai te chamar em instantes 🙏" });
    return { error: "pagamentos_nao_configurados" };
  }
  const orderId = rid("or");
  // Contato de teste (número começa com 000 — nenhum WhatsApp real usa): Pix simulado, sem chamar o Mercado Pago
  const isTest = /^000\d+@/.test(lead.chat_id);
  const r = isTest ? new Response(JSON.stringify({ id: "teste_" + orderId, status: "pending", point_of_interaction: { transaction_data: {
      qr_code: "PIX-DE-TESTE-" + orderId, qr_code_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" } } }), { status: 201 })
    : await fetch("https://api.mercadopago.com/v1/payments", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${sec.mp_access_token}`, "X-Idempotency-Key": orderId },
    body: JSON.stringify({
      transaction_amount: Math.max(1, total) / 100, payment_method_id: "pix",
      description: desc.slice(0, 200),
      payer: { email: `cliente.${lead.id}@colaboradorautomatico.com.br`, first_name: (lead.name || "Cliente").split(" ")[0] },
      external_reference: orderId,
      notification_url: `${FN_URL}/mp-webhook?ws=${lead.workspace_id}`,
      date_of_expiration: new Date(Date.now() + 24 * HOUR).toISOString().replace("Z", "-00:00"),
    }),
  });
  const pay = await r.json();
  const td = pay?.point_of_interaction?.transaction_data;
  if (!r.ok || !td?.qr_code) {
    console.error("mercadopago", r.status, JSON.stringify(pay).slice(0, 400));
    await sb.from("conversations").update({ attention: true }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id);
    if (opts.queue) return { error: "mercado_pago_falhou" };
    await send(bot, lead, { text: "Não consegui gerar o Pix agora 😕 Já avisei a equipe, tente de novo em alguns minutos." });
    return { error: "mercado_pago_falhou" };
  }
  await sb.from("orders").insert({
    workspace_id: lead.workspace_id, id: orderId, lead_id: lead.id, agent_id: lead.agent_id, kind: c ? (list.length === 1 ? item.kind : "custom") : item.kind,
    product_id: item?.id && !String(item.id).startsWith("c:") ? item.id : null, product_name: c ? desc.slice(0, 200) : item.name,
    amount_cents: base, bump_cents: total - base, fee_cents: 0, status: "pendente", via: s.pending.via || "direta", source: lead.source, link_id: lead.link_id,
    recovered: !!opts.recovery, payment_id: String(pay.id), pix_code: td.qr_code,
    discount: c ? (listTotal ? Math.max(0, Math.round(100 - (c.amount / listTotal) * 100)) : 0) : s.pending.discount || 0,
    items: c ? { custom: true, products: list.map((p: any) => p.id).filter((id: string) => !id.startsWith("c:")), contents: list.map((p: any) => p.id).filter((id: string) => id.startsWith("c:")), description: c.description || null, list_cents: listTotal } : { bumps: bumps.map((b: any) => b.id) },
    created_at: new Date().toISOString(), origin: "bot",
  });
  s.lastOrder = orderId; await setSession(lead, s);
  // itens do pedido (preço acordado por item) e registro da cobrança
  if (c && list.length) await saveOrderItems(lead.workspace_id, orderId, list.map((p: any) => ({ id: p.id, name: p.name, kind: p.kind, price_cents: p.price_cents })), total);
  await sb.from("payments").insert({ workspace_id: lead.workspace_id, order_id: orderId, mp_payment_id: String(pay.id), amount_cents: total, status: pay.status || "pending",
    status_detail: pay.status_detail || null, transaction_reference: orderId, pix_copy_paste: td.qr_code, expiration_date: pay.date_of_expiration || new Date(Date.now() + 24 * HOUR).toISOString() });
  const resumo = `Seu pedido: **${desc}**\nTotal: **${brl(total)}**${c && listTotal > total ? ` (de ~${brl(listTotal)}~)` : ""}\n\nPague com o Pix abaixo. Assim que o pagamento cair, a confirmação chega aqui ✅`;
  // IA: a própria mensagem da IA explica; o código vai SOZINHO (tocar e segurar copia só o código, sem texto junto)
  const pixMsgs: Out[] = agent.mode === "ia"
    ? [{ text: td.qr_code }]
    : [{ photoBase64: td.qr_code_base64, caption: resumo }, { text: "Pix copia e cola 👇" }, { text: td.qr_code }];
  if (opts.queue) opts.queue.push(...pixMsgs); else for (const m of pixMsgs) await send(bot, lead, m);
  if (!opts.recovery && agent.mode !== "ia") { // IA tem a própria retomada (sem desconto automático do modelo de plano)
    const rc = agent.flow?.recuperacao;
    if (rc?.enabled !== false && rc?.steps?.length) {
      let t = Date.now() + (rc.window || 30) * MIN;
      for (let i = 0; i < rc.steps.length; i++) {
        if (i > 0) t += (rc.steps[i].delay || 1) * unitMs(rc.steps[i].unit);
        await schedule(lead.workspace_id, "recuperacao", new Date(t), { orderId, botId: bot.id, idx: i });
      }
    }
  }
  return { orderId, total };
}

// ---------------------------------------------------------------- pagamento aprovado
export async function fulfill(ws: string, orderId: string) {
  await reopenOnPayment(ws, orderId);
  const { data: order } = await sb.from("orders").select("*").eq("workspace_id", ws).eq("id", orderId).maybeSingle();
  if (!order || order.status === "pago") return;
  const { data: leadRow } = await sb.from("leads").select("*").eq("workspace_id", ws).eq("id", order.lead_id).maybeSingle();
  const lead = leadRow as Lead;
  const bot = lead?.bot_id ? await getBot(lead.bot_id) : null;
  const { agent, products } = await getAgent(ws, order.agent_id);
  const fee = await feeFor(ws, agent, order.amount_cents + (order.bump_cents || 0));
  // idempotência: só um processo consegue marcar como pago (evita entrega duplicada se o aviso chegar 2 vezes)
  const { data: claimed } = await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString(), fee_cents: fee })
    .eq("workspace_id", ws).eq("id", orderId).neq("status", "pago").select("id").maybeSingle();
  if (!claimed) return;
  // cancela recuperações pendentes deste lead
  await sb.from("jobs").update({ status: "cancelado" }).eq("workspace_id", ws).eq("kind", "recuperacao").eq("status", "pendente").in("payload->>orderId", [orderId]);
  // chamada de vídeo: confirma o horário e avisa (não usa o texto de pós-venda dos planos)
  if (order.items?.call_id) {
    await confirmCallForOrder(ws, order, bot, lead || null, agent);
    if (lead) await logMsg(lead, "sistema", `Pagamento confirmado: ${order.product_name} (${brl(order.amount_cents + (order.bump_cents || 0))})`);
    return;
  }
  if (!bot || !lead) return;
  const custom = !!order.items?.custom;
  const bought = custom
    ? ((order.items.products || []) as string[]).map((id) => products.find((p) => p.id === id)).filter(Boolean)
    : [products.find((p) => p.id === order.product_id), ...((order.items?.bumps || []) as string[]).map((id) => products.find((p) => p.id === id))].filter(Boolean);
  let link = "";
  for (const pl of bought.filter((p: any) => p.kind === "plan")) { const l = await grantAccess(bot, lead, pl, order); if (l) link = link ? `${link}\n${l}` : l; }
  const packs = bought.filter((p: any) => p.kind === "pack");
  const hasContents = (order.items?.contents || []).length > 0;
  const { count: queued } = await sb.from("deliveries").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("order_id", orderId);
  const aiContentSale = agent?.mode === "ia" && (hasContents || !!queued) && !bought.some((p: any) => p.kind === "plan");
  if (aiContentSale) {
    const PAID = agent?.ai?.noEmoji
      ? ["caiu aqui, valeu demais! tá aí pra vc", "recebi aqui, prontinho. olha aí", "caiu certinho, tá aqui pra vc", "prontinho, já caiu. tá aí"]
      : ["Caiu aqui ✅ Tá aí 👇", "Recebi aqui, valeu! Olha aí 👇", "Pagamento certinho ✅ Segue 👇", "Prontinho, caiu ✅ Tá aqui 👇"];
    await send(bot, lead, { text: String(agent?.ai?.paidText || "").trim() || PAID[Math.floor(Math.random() * PAID.length)] });
  }
  if (hasContents || queued) {
    await prepareDeliveries(ws, orderId, lead.id);
    const r = await runDeliveries(ws, orderId, bot, lead);
    if (r.fail) {
      await sb.from("conversations").update({ attention: true }).eq("workspace_id", ws).eq("lead_id", lead.id);
      await logMsg(lead, "sistema", `Entrega com ${r.fail} falha(s). O sistema tenta de novo sozinho; veja em Entregas.`);
    }
  }
  if (custom && !bought.length && !hasContents) {
    await sb.from("conversations").update({ attention: true }).eq("workspace_id", ws).eq("lead_id", lead.id);
    await logMsg(lead, "sistema", `Cobrança avulsa paga: ${order.product_name}. Entregue manualmente.`);
  }
  for (const pk of packs) {
    const files = await mediaUrls(ws, pk.files || []);
    await send(bot, lead, { text: `📦 **${pk.name}**${pk.description ? `\n${pk.description}` : ""}`, media: files });
  }
  if (aiContentSale) {
    await logMsg(lead, "sistema", `Pagamento confirmado: ${order.product_name} (${brl(order.amount_cents + (order.bump_cents || 0))})`);
    await notifyOwner(bot, `💰 Venda paga: ${order.product_name} — ${brl(order.amount_cents + (order.bump_cents || 0))} (${lead.name || "cliente"}). O conteúdo já foi enviado.`);
    return;
  } // venda avulsa pela IA: sem o texto de pós-venda dos planos
  const pv = agent?.flow?.posvenda;
  const offer = pv?.enabled !== false && pv?.offerPackId ? products.find((p) => p.id === pv.offerPackId && !bought.some((b: any) => b.id === p.id)) : null;
  const text = pv?.enabled !== false && pv?.text ? fill(pv.text, lead, { link: link || "(o link de acesso chega em uma mensagem separada)" }) : `Pagamento confirmado ✅${link ? `\nSeu acesso: ${link}` : ""}`;
  await send(bot, lead, { text, buttons: offer ? [{ label: `${offer.name} — ${brl(offer.price_cents)}`, data: `p:${offer.id}:0` }] : [] });
  await logMsg(lead, "sistema", `Pagamento confirmado: ${order.product_name} (${brl(order.amount_cents + (order.bump_cents || 0))})`);
}
async function feeFor(ws: string, agent: any, gross: number) {
  const { data: w } = await sb.from("workspaces").select("billing_model").eq("id", ws).maybeSingle();
  if (w?.billing_model === "proprio") return 50;
  return Math.max(149, Math.round(gross * (agent?.mode === "ia" ? 0.1 : 0.05)));
}
async function grantAccess(bot: Bot, lead: Lead, plan: any, order: any) {
  const { data: dest } = plan.destination_id ? await sb.from("destinations").select("*").eq("workspace_id", lead.workspace_id).eq("id", plan.destination_id).maybeSingle() : { data: null };
  const days = plan.period === "custom" ? plan.custom_days || 30 : PERIOD_DAYS[plan.period] || 30;
  const { data: prev } = await sb.from("subscriptions").select("*").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).eq("product_id", plan.id).eq("status", "ativa").maybeSingle();
  const startFrom = prev?.expires_at && new Date(prev.expires_at).getTime() > Date.now() ? new Date(prev.expires_at).getTime() : Date.now();
  const expires = new Date(startFrom + days * DAY).toISOString();
  let link = "";
  if (dest?.chat_id) {
    if (bot.platform === "telegram") {
      await tg(bot, "unbanChatMember", { chat_id: dest.chat_id, user_id: Number(lead.chat_id), only_if_banned: true });
      const r = await tg(bot, "createChatInviteLink", { chat_id: dest.chat_id, member_limit: 1, expire_date: Math.floor(Date.now() / 1000) + 7 * 86400, name: `pedido ${order.id}`.slice(0, 32) });
      link = r?.result?.invite_link || "";
    } else if (bot.instance === "ext") {
      // WhatsApp pela extensão: a própria extensão pega o link do grupo e envia ao cliente
      await sb.from("wa_outbox").insert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: lead.chat_id,
        payload: { inviteGroup: dest.chat_id, text: `🔑 Seu acesso ao grupo *${dest.name || plan.name}*: {link}` } });
      link = "";
    } else {
      try {
        const r = await evo(bot.workspace_id, `/group/inviteCode/${bot.instance}?groupJid=${encodeURIComponent(dest.chat_id)}`, undefined, "GET");
        link = r?.inviteUrl || (r?.inviteCode ? `https://chat.whatsapp.com/${r.inviteCode}` : "");
      } catch (e) { console.error("inviteCode", e); }
    }
  }
  if (prev) await sb.from("subscriptions").update({ expires_at: expires, order_id: order.id, warned_at: null, winback_at: null, invite_link: link || prev.invite_link }).eq("id", prev.id);
  else await sb.from("subscriptions").insert({ workspace_id: lead.workspace_id, lead_id: lead.id, agent_id: lead.agent_id, product_id: plan.id, order_id: order.id, chat_id: dest?.chat_id || null, destination_id: dest?.id || null, expires_at: expires, invite_link: link });
  if (!dest?.chat_id) await logMsg(lead, "sistema", "Atenção: o plano não tem um canal vinculado (Canais & Grupos), então nenhum link de acesso foi gerado.");
  return link;
}

// ---------------------------------------------------------------- IA (OpenAI)
export async function leadContext(lead: Lead) {
  const { data: ords } = await sb.from("orders").select("product_name,status,amount_cents,created_at").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).order("created_at", { ascending: false }).limit(5);
  const ctx: string[] = [];
  for (const o of ords || []) ctx.push(`Pedido ${o.product_name} (${brl(o.amount_cents)}): ${o.status === "pago" ? "PAGO — já é cliente" : o.status === "pendente" ? "Pix gerado e ainda não pago" : o.status}`);
  if (!ctx.length) ctx.push("Ainda não comprou nada.");
  return ctx;
}
export function floorFor(ai: any, p: any) {
  const min = Number(ai?.minPrices?.[p.id] || 0);
  if (min > 0) return Math.min(p.price_cents, Math.round(min * 100));
  const maxDisc = ai?.negStyle === "nunca" ? 0 : Number(ai?.maxDiscount || 0);
  return Math.ceil(p.price_cents * (1 - maxDisc / 100));
}
// Agentes de IA: o cérebro central fica em brain.ts (GABI_ORCHESTRATOR)
export async function onAiText(bot: Bot, lead: Lead, text: string) {
  return orchestrate(bot, lead, text);
}

// ---------------------------------------------------------------- texto livre
async function reopenOnPayment(ws: string, orderId: string) {
  const { data: o } = await sb.from("orders").select("lead_id").eq("workspace_id", ws).eq("id", orderId).maybeSingle();
  if (o?.lead_id) await sb.from("conversations").update({ handler: "ia" }).eq("workspace_id", ws).eq("lead_id", o.lead_id).eq("handler", "encerrado");
}
// Várias pessoas ao mesmo tempo: cada contato tem sua própria fila. Se a pessoa manda 3 mensagens seguidas,
// o agente espera ela terminar, lê tudo junto e responde uma vez (sem respostas cruzadas ou duplicadas).
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function inbound(bot: Bot, lead: Lead, text: string, extId?: string | null, type = "text") {
  const logged = await logMsg(lead, "lead", text, extId, type);
  if (logged === "dup") return; // mesma mensagem entregue duas vezes pelo canal: ignora
  if ((lead as any).blocked) return; // contato bloqueado: registra e não responde
  await sb.from("lead_inbox").insert({ workspace_id: lead.workspace_id, lead_id: lead.id, text });
  // mensagem que parece completa (pergunta, frase com várias palavras) espera menos; "oi" solto espera a pessoa terminar
  const t = text.trim();
  const complete = /[?!.]$/.test(t) || t.split(/\s+/).length >= 4;
  return drainInbox(bot, lead, complete ? 1200 : 2500);
}
/** Quando chegou a primeira mensagem do lote que está sendo respondido (para descontar a espera do "digitando"). */
export const batchStart = new Map<string, number>();
/** Processa as mensagens pendentes do contato (uma resposta para o lote). Usado na chegada e na retomada do tick (Fase 8). */
export async function drainInbox(bot: Bot, lead: Lead, waitMs = 2500) {
  const pending = async () => (await sb.from("lead_inbox").select("id", { count: "exact", head: true }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).eq("done", false)).count || 0;
  const started = Date.now();
  while (Date.now() - started < 100_000) {
    const { data: got } = await sb.rpc("try_lead_lock", { p_ws: lead.workspace_id, p_lead: lead.id, p_secs: 120 });
    if (!got) { if (!(await pending())) return; await sleep(1500); continue; } // outro processo está respondendo este contato
    try {
      if (waitMs) await sleep(waitMs); // espera a pessoa terminar de digitar
      // reserva atômica do lote: só quem marcar "done" processa (duas execuções nunca respondem o mesmo lote)
      const { data: msgs } = await sb.from("lead_inbox").update({ done: true }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).eq("done", false).select("id,text,created_at");
      if (!msgs?.length) return;
      msgs.sort((a, b) => a.id - b.id);
      batchStart.set(lead.id, Date.parse(msgs[0].created_at));
      await onText(bot, lead, msgs.map((m) => m.text).join("\n"), true);
    } catch (e) { console.error("inbound", e); }
    finally { await sb.from("lead_locks").delete().eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id); }
    if (!(await pending())) return;
  }
}
/** Tick: mensagens que ficaram sem resposta (processo caiu no meio) são retomadas. */
export async function resumeInbox(count: (k: string) => void) {
  const old = new Date(Date.now() - 90_000).toISOString(), floor = new Date(Date.now() - 6 * 3_600_000).toISOString();
  const { data } = await sb.from("lead_inbox").select("workspace_id,lead_id").eq("done", false).lt("created_at", old).gt("created_at", floor).order("id").limit(30);
  const seen = new Set<string>();
  for (const r of data || []) {
    if (seen.has(r.lead_id) || seen.size >= 3) continue; seen.add(r.lead_id);
    const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", r.workspace_id).eq("id", r.lead_id).maybeSingle();
    const bot = lead?.bot_id ? await getBot(lead.bot_id) : null;
    if (!lead || !bot || lead.blocked) { await sb.from("lead_inbox").update({ done: true }).eq("workspace_id", r.workspace_id).eq("lead_id", r.lead_id).eq("done", false); continue; }
    await drainInbox(bot, lead as Lead, 0); count("mensagens_retomadas");
  }
}
export async function onText(bot: Bot, lead: Lead, text: string, logged = false) {
  if (!logged) await logMsg(lead, "lead", text);
  const { data: conv } = await sb.from("conversations").select("handler").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).maybeSingle();
  if (conv?.handler === "encerrado") return; // parou de responder para economizar (cliente enrolando)
  if (conv?.handler === "humano") { await sb.from("conversations").update({ attention: true, updated_at: new Date().toISOString() }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id); return; }
  // WhatsApp: resposta numérica escolhe a opção
  if (bot.platform === "whatsapp" && /^\s*\d{1,2}\s*$/.test(text)) {
    const s = await getSession(lead); const opt = s.options?.[Number(text) - 1];
    if (opt) return onData(bot, lead, opt);
  }
  const { agent, products } = await getAgent(bot.workspace_id, bot.agent_id);
  if (agent?.mode === "ia") return onAiText(bot, lead, text);
  if (/^(oi|ol[aá]|bom dia|boa tarde|boa noite|menu|in[ií]cio|start|come[çc]ar)\b/i.test(text.trim())) return onStart(bot, lead);
  return send(bot, lead, { text: "Escolha uma das opções abaixo 👇", buttons: openingButtons(agent || {}, products) });
}
// botões (callback_data / opção numérica)
export async function onData(bot: Bot, lead: Lead, data: string) {
  const [k, a, b] = data.split(":");
  if (k === "p") { await logMsg(lead, "lead", `Escolheu: ${a}`); return onProduct(bot, lead, a, Number(b || 0)); }
  if (k === "b") return onBump(bot, lead, a === "1", b);
}

// ---------------------------------------------------------------- autenticação do painel
export async function userWorkspace(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  const { data } = await sb.auth.getUser(auth.replace("Bearer ", ""));
  if (!data?.user) return null;
  const { data: ws } = await sb.from("workspaces").select("id").eq("owner_id", data.user.id).maybeSingle();
  return ws?.id as string | undefined;
}

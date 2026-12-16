// CHAMADAS DE VÍDEO — a IA vende e agenda; quem faz a chamada é a pessoa real, pelo link enviado na hora.
// Configuração por agente (agents.ai.calls): dias, horário, durações/preços, link fixo opcional.
// Horário reservado enquanto o Pix não é pago (hold); o banco impede dois horários sobrepostos (exclusion constraint).
import { sb, send, logMsg, getBot, brl, notifyOwner, Bot, Lead } from "./engine.ts";
import { stripEmoji } from "./identity.ts";

export type CallOption = { min: number; price: number }; // price em centavos
export type CallCfg = { about?: string; enabled: boolean; offsetMin: number; start: string; end: string; days: number[]; options: CallOption[]; link: string; leadMin: number; step: number; holdMin: number };

const DEFAULT: CallCfg = { enabled: false, offsetMin: -180, start: "14:00", end: "23:30", days: [0, 1, 2, 3, 4, 5, 6],
  options: [{ min: 15, price: 4000 }, { min: 30, price: 7000 }], link: "", leadMin: 30, step: 30, holdMin: 30 };

export function callCfg(ai: any): CallCfg | null {
  const c = ai?.calls;
  if (!c?.enabled) return null;
  const options = (Array.isArray(c.options) ? c.options : DEFAULT.options)
    .map((o: any) => ({ min: Math.round(Number(o.min)), price: Math.round(Number(o.price)) }))
    .filter((o: CallOption) => o.min >= 5 && o.min <= 180 && o.price > 0);
  return { ...DEFAULT, ...c, enabled: true, options: options.length ? options : DEFAULT.options,
    days: Array.isArray(c.days) && c.days.length ? c.days.map(Number) : DEFAULT.days, link: String(c.link || "").trim() };
}

const hm = (s: string) => { const [h, m] = String(s).split(":").map(Number); return (h || 0) * 60 + (m || 0); };
const pad = (n: number) => String(n).padStart(2, "0");
/** data/hora no fuso do agente (sem horário de verão: offset fixo) */
export function local(d: Date, cfg: CallCfg) {
  const x = new Date(d.getTime() + cfg.offsetMin * 60_000);
  return { y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate(), wd: x.getUTCDay(), min: x.getUTCHours() * 60 + x.getUTCMinutes() };
}
export function fromLocal(y: number, mo: number, d: number, minOfDay: number, cfg: CallCfg) {
  return new Date(Date.UTC(y, mo - 1, d, 0, 0) + minOfDay * 60_000 - cfg.offsetMin * 60_000);
}
/** "terça, 15/12/2026, 21:10" — data e hora de agora no fuso do agente (o modelo não sabe a data sozinho) */
export function nowLabel(cfg: { offsetMin: number }, now = new Date()) {
  const a = local(now, cfg as CallCfg);
  return `${WD[a.wd]}, ${pad(a.d)}/${pad(a.mo)}/${a.y}, ${pad(Math.floor(a.min / 60))}:${pad(a.min % 60)}`;
}
const WD = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
/** "hoje às 20:00" / "amanhã às 14:30" / "sexta (18/12) às 21:00" */
export function whenLabel(d: Date, cfg: CallCfg, now = new Date()) {
  const a = local(d, cfg), n = local(now, cfg);
  const dayN = Date.UTC(a.y, a.mo - 1, a.d), dayNow = Date.UTC(n.y, n.mo - 1, n.d);
  const diff = Math.round((dayN - dayNow) / 86_400_000);
  const hh = `${pad(Math.floor(a.min / 60))}:${pad(a.min % 60)}`;
  const day = diff === 0 ? "hoje" : diff === 1 ? "amanhã" : `${WD[a.wd]} (${pad(a.d)}/${pad(a.mo)})`;
  return `${day} às ${hh}`;
}
/** "YYYY-MM-DD HH:MM", "DD/MM HH:MM", "hoje 20:00", "amanhã 20h" → Date (no fuso do agente) */
export function parseStart(txt: string, cfg: CallCfg, now = new Date()): Date | null {
  const s = String(txt || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  const tm = s.match(/(\d{1,2})\s*(?:h|:)\s*(\d{2})?/);
  if (!tm) return null;
  const minOfDay = Number(tm[1]) * 60 + Number(tm[2] || 0);
  const n = local(now, cfg);
  let y = n.y, mo = n.mo, d = n.d;
  const iso = s.match(/(\d{4})-(\d{2})-(\d{2})/), br = s.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (iso) { y = +iso[1]; mo = +iso[2]; d = +iso[3]; if (y < n.y) y = n.y; } // o modelo às vezes erra o ano
  else if (br) { d = +br[1]; mo = +br[2]; if (br[3]) y = +br[3] < 100 ? 2000 + +br[3] : +br[3]; else if (mo < n.mo) y = n.y + 1; }
  else if (/amanha/.test(s)) { const t = new Date(Date.UTC(n.y, n.mo - 1, n.d) + 86_400_000); y = t.getUTCFullYear(); mo = t.getUTCMonth() + 1; d = t.getUTCDate(); }
  else {
    const wi = WD.map((w) => w.normalize("NFD").replace(/[̀-ͯ]/g, "")).findIndex((w) => s.includes(w));
    if (wi >= 0) { const add = (wi - n.wd + 7) % 7 || 7; const t = new Date(Date.UTC(n.y, n.mo - 1, n.d) + add * 86_400_000); y = t.getUTCFullYear(); mo = t.getUTCMonth() + 1; d = t.getUTCDate(); }
  }
  return fromLocal(y, mo, d, minOfDay, cfg);
}

/** Motivo pelo qual um horário não serve (ou null se serve), sem olhar a agenda. */
export function slotProblem(start: Date, dur: number, cfg: CallCfg, now = new Date()) {
  const a = local(start, cfg);
  if (start.getTime() < now.getTime() + cfg.leadMin * 60_000) return "muito_em_cima";
  if (!cfg.days.includes(a.wd)) return "dia_sem_atendimento";
  if (a.min < hm(cfg.start) || a.min + dur > hm(cfg.end)) return "fora_do_horario";
  if (start.getTime() > now.getTime() + 14 * 86_400_000) return "muito_distante";
  return null;
}

export async function expireHolds(agentId?: string) {
  let q = sb.from("video_calls").update({ status: "expirada", updated_at: new Date().toISOString() }).eq("status", "aguardando_pagamento").lt("hold_until", new Date().toISOString());
  if (agentId) q = q.eq("agent_id", agentId);
  const { data } = await q.select("id");
  return (data || []).length;
}

async function busy(agentId: string, from: Date, to: Date) {
  const { data } = await sb.from("video_calls").select("starts_at,ends_at").eq("agent_id", agentId).in("status", ["aguardando_pagamento", "confirmada"])
    .lt("starts_at", to.toISOString()).gt("ends_at", from.toISOString());
  return (data || []).map((r) => [Date.parse(r.starts_at), Date.parse(r.ends_at)] as [number, number]);
}

/** Horários livres para uma duração, a partir de um dia (até `days` dias), no máximo `limit`. */
export async function freeSlots(agentId: string, cfg: CallCfg, dur: number, opts: { from?: Date; days?: number; limit?: number; now?: Date } = {}) {
  const now = opts.now || new Date();
  await expireHolds(agentId);
  const base = local(opts.from || now, cfg);
  const startDay = Date.UTC(base.y, base.mo - 1, base.d);
  const out: Date[] = [];
  const horizonEnd = new Date(startDay + (opts.days || 2) * 86_400_000 - cfg.offsetMin * 60_000);
  const taken = await busy(agentId, fromLocal(base.y, base.mo, base.d, 0, cfg), horizonEnd);
  for (let k = 0; k < (opts.days || 2) && out.length < (opts.limit || 8); k++) {
    const t = new Date(startDay + k * 86_400_000);
    for (let m = hm(cfg.start); m + dur <= hm(cfg.end) && out.length < (opts.limit || 8); m += cfg.step) {
      const st = fromLocal(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), m, cfg);
      if (slotProblem(st, dur, cfg, now)) continue;
      const a = st.getTime(), b = a + dur * 60_000;
      if (taken.some(([x, y]) => a < y && b > x)) continue;
      out.push(st);
    }
  }
  return out;
}

/** Reserva o horário (aguardando pagamento). Devolve a chamada ou o motivo da recusa. */
export async function holdCall(ws: string, agentId: string, leadId: string, cfg: CallCfg, dur: number, start: Date, now = new Date()) {
  const opt = cfg.options.find((o) => o.min === dur);
  if (!opt) return { ok: false as const, error: "duracao_invalida", options: cfg.options };
  const prob = slotProblem(start, dur, cfg, now);
  if (prob) return { ok: false as const, error: prob };
  await expireHolds(agentId);
  // a mesma pessoa só segura um horário por vez: a reserva anterior não paga é liberada
  await sb.from("video_calls").update({ status: "cancelada", updated_at: now.toISOString() }).eq("workspace_id", ws).eq("lead_id", leadId).eq("status", "aguardando_pagamento");
  const { data, error } = await sb.from("video_calls").insert({ workspace_id: ws, agent_id: agentId, lead_id: leadId, duration_min: dur, price_cents: opt.price,
    starts_at: start.toISOString(), ends_at: new Date(start.getTime() + dur * 60_000).toISOString(), hold_until: new Date(now.getTime() + cfg.holdMin * 60_000).toISOString() }).select("*").single();
  if (error) return { ok: false as const, error: /sobreposicao|23P01|exclusion/i.test(error.message + (error as any).code) ? "horario_ocupado" : "falha_ao_reservar", detail: error.message };
  return { ok: true as const, call: data, price: opt.price };
}

function roomLink(cfg: CallCfg, call: any) {
  if (cfg.link) return cfg.link;
  return `https://meet.jit.si/chamada-${String(call.id).replace(/-/g, "").slice(0, 16)}`;
}
const say = (ai: any, x: string) => (ai?.noEmoji ? stripEmoji(x) : x);

/** Pagamento aprovado de uma chamada: confirma o horário e avisa. Devolve true se tratou o pedido. */
export async function confirmCallForOrder(ws: string, order: any, bot: Bot | null, lead: Lead | null, agent: any) {
  const callId = order?.items?.call_id;
  if (!callId) return false;
  const { data: call } = await sb.from("video_calls").select("*").eq("workspace_id", ws).eq("id", callId).maybeSingle();
  if (!call) return false;
  const cfg = callCfg(agent?.ai) || { ...DEFAULT, enabled: true } as CallCfg;
  if (call.status === "confirmada") return true;
  const link = roomLink(cfg, call);
  const { error } = await sb.from("video_calls").update({ status: "confirmada", confirmed_at: new Date().toISOString(), hold_until: null, link, order_id: order.id, updated_at: new Date().toISOString() })
    .eq("id", call.id).in("status", ["aguardando_pagamento", "expirada", "cancelada"]);
  if (!bot || !lead) return true;
  const quando = whenLabel(new Date(call.starts_at), cfg);
  if (error) { // pagou depois que o horário venceu e outra pessoa pegou: remarca com a equipe
    await sb.from("conversations").update({ attention: true }).eq("workspace_id", ws).eq("lead_id", lead.id);
    await logMsg(lead, "sistema", `Chamada paga (${call.duration_min} min, ${quando}) mas o horário já estava ocupado: remarque com a pessoa.`);
    await send(bot, lead, { text: say(agent?.ai, "caiu aqui, obrigada! esse horário acabou de ser ocupado, mas já vou ver outro pra vc, tá? não perde nada") });
    return true;
  }
  await send(bot, lead, { text: say(agent?.ai, `caiu aqui, obrigada! nossa chamada de ${call.duration_min} min tá marcada pra ${quando}. uns minutinhos antes eu te mando o link aqui`) });
  await sb.from("conversations").update({ attention: true }).eq("workspace_id", ws).eq("lead_id", lead.id);
  await logMsg(lead, "sistema", `Chamada de vídeo confirmada: ${call.duration_min} min, ${quando} (${brl(call.price_cents)}). Link: ${link}`);
  await notifyOwner(bot, `📅 Chamada paga: ${call.duration_min} min, ${quando} — ${brl(call.price_cents)} (${lead.name || "cliente"}). Sala: ${link}`);
  return true;
}

/** Tick: vence reservas não pagas, manda o link perto da hora e fecha chamadas que já passaram. */
export async function callsTick(count: (k: string) => void) {
  const n = await expireHolds(); for (let i = 0; i < n; i++) count("chamadas_reserva_vencida");
  const soon = new Date(Date.now() + 10 * 60_000).toISOString();
  const { data: due } = await sb.from("video_calls").select("*").eq("status", "confirmada").is("link_sent_at", null).lte("starts_at", soon).gt("ends_at", new Date().toISOString()).limit(20);
  for (const c of due || []) {
    const { data: got } = await sb.from("video_calls").update({ link_sent_at: new Date().toISOString() }).eq("id", c.id).is("link_sent_at", null).select("id");
    if (!got?.length) continue;
    const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", c.workspace_id).eq("id", c.lead_id).maybeSingle();
    const bot = lead?.bot_id ? await getBot(lead.bot_id) : null;
    if (!lead || !bot) continue;
    const { data: ag } = await sb.from("agents").select("ai").eq("workspace_id", c.workspace_id).eq("id", c.agent_id).maybeSingle();
    await send(bot, lead as Lead, { text: say(ag?.ai, "oii, tá quase na hora da nossa chamada! entra por esse link que eu já tô indo:") });
    await send(bot, lead as Lead, { text: c.link });
    await sb.from("conversations").update({ attention: true }).eq("workspace_id", c.workspace_id).eq("lead_id", c.lead_id);
    await logMsg(lead as Lead, "sistema", `Hora da chamada de vídeo (${c.duration_min} min). Entre agora: ${c.link}`);
    await notifyOwner(bot, `🔔 Chamada com ${lead.name || "cliente"} em até 10 min (${c.duration_min} min). Entre na sala: ${c.link}`);
    count("chamadas_link_enviado");
  }
  const { data: past } = await sb.from("video_calls").update({ status: "realizada", updated_at: new Date().toISOString() }).eq("status", "confirmada").lt("ends_at", new Date(Date.now() - 15 * 60_000).toISOString()).select("id");
  for (const _ of past || []) count("chamadas_encerradas");
}

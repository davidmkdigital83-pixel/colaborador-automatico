// Fila do motor — chamada a cada minuto pelo pg_cron (cabeçalho x-cron-secret)
import { runDeliveries } from "./content.ts";
import { canRecover, recoveryText, rulesOf, event, expireOffers } from "./sales.ts";
import { reconcilePayments } from "./payment_adapter.ts";
import { sb, json, getBot, getAgent, getSession, setSession, send, fill, brl, productButtons, createPix, tgCall, evo, waRaw, mediaUrls, toTelegramHtml, Lead, Bot } from "./engine.ts";

const DAY = 86_400_000;

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const started = Date.now(); const done: Record<string, number> = {};
  const count = (k: string) => (done[k] = (done[k] || 0) + 1);
  try {
    // 1) tarefas vencidas
    const { data: jobs } = await sb.from("jobs").select("*").eq("status", "pendente").lte("run_at", new Date().toISOString()).order("run_at").limit(40);
    for (const j of jobs || []) {
      if (Date.now() - started > 45_000) break;
      const { data: claimed } = await sb.from("jobs").update({ status: "rodando", attempts: (j.attempts || 0) + 1 }).eq("id", j.id).eq("status", "pendente").select().maybeSingle();
      if (!claimed) continue;
      try { await runJob(j); await sb.from("jobs").update({ status: "feito" }).eq("id", j.id); count(j.kind); }
      catch (e) { await sb.from("jobs").update({ status: j.attempts >= 2 ? "erro" : "pendente", last_error: (e as Error).message, run_at: new Date(Date.now() + 120_000).toISOString() }).eq("id", j.id); }
    }
    // 2) assinaturas: aviso de vencimento, expiração e win-back
    await subscriptions(count);
    await retryDeliveries(count);
    await expireOffers(count);
    await reconcilePayments(count);
    // 3) posts e mailings agendados
    await scheduled(count);
  } catch (e) { console.error("tick", e); }
  return json({ ok: true, done, ms: Date.now() - started });
};

async function leadAndBot(ws: string, leadId: string) {
  const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", ws).eq("id", leadId).maybeSingle();
  const bot = lead?.bot_id ? await getBot(lead.bot_id) : null;
  return { lead: lead as Lead | null, bot };
}

export async function runJob(j: any) {
  const ws = j.workspace_id, p = j.payload || {};
  if (j.kind === "lembrete") {
    const { lead, bot } = await leadAndBot(ws, p.leadId); if (!lead || !bot) return;
    if ((lead as any).do_not_contact) return; // pediu para não receber mensagens
    const { count } = await sb.from("orders").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("lead_id", lead.id);
    if (count) return; // já escolheu/comprou
    const { agent, products } = await getAgent(ws, bot.agent_id);
    const sends = agent?.flow?.lembrete?.sends || []; const s = sends[p.idx]; if (!s) return;
    const disc = Number(s.discount || 0);
    await send(bot, lead, { text: fill(s.text, lead) + (disc ? `\n\n🔥 **${disc}% OFF** só neste aviso` : ""), buttons: productButtons(products, disc, (x) => x.kind === "plan") });
    if (p.idx === sends.length - 1 && agent?.flow?.lembrete?.after === "repetir")
      await sb.from("jobs").insert({ workspace_id: ws, kind: "lembrete", run_at: new Date(Date.now() + 3 * DAY).toISOString(), payload: p });
  }
  if (j.kind === "recuperacao") {
    const { data: order } = await sb.from("orders").select("*").eq("workspace_id", ws).eq("id", p.orderId).maybeSingle();
    if (!order || order.status !== "pendente") return;
    const { lead, bot } = await leadAndBot(ws, order.lead_id); if (!lead || !bot) return;
    if ((lead as any).do_not_contact) return; // pediu para não receber mensagens
    const { agent, products } = await getAgent(ws, order.agent_id);
    const step = agent?.flow?.recuperacao?.steps?.[p.idx]; if (!step) return;
    await send(bot, lead, { text: fill(step.text, lead) });
    if (Number(step.discount) > 0) {
      await sb.from("orders").update({ status: "expirado" }).eq("workspace_id", ws).eq("id", order.id);
      const s = await getSession(lead);
      s.pending = { productId: order.product_id, discount: Math.max(order.discount || 0, Number(step.discount)), bumps: order.items?.bumps || [], idx: 99, via: "recuperacao" };
      await setSession(lead, s);
      await createPix(bot, lead, agent, products, s, { recovery: 1 });
      // recuperações seguintes passam a valer para o novo pedido
      await sb.from("jobs").update({ payload: { ...p, orderId: s.lastOrder } }).eq("workspace_id", ws).eq("kind", "recuperacao").eq("status", "pendente").eq("payload->>orderId", order.id);
    }
  }
  if (j.kind === "retomada") {
    // Recovery Engine: no máximo uma retomada por contato a cada 7 dias; respeita opt-out, bloqueio e atendimento humano
    const { lead, bot } = await leadAndBot(ws, p.leadId); if (!lead || !bot) return;
    const why = await canRecover(ws, lead.id);
    if (why) { await event(ws, lead.id, p.offerId || null, "RETOMADA", "skipped", null, null, { motivo: why, tipo: p.kind }); return; }
    const { agent } = await getAgent(ws, bot.agent_id || "");
    const rules = rulesOf(agent?.ai);
    if (!rules.recovery) return;
    let item = "", offerId: string | null = null;
    if (p.kind === "pagamento") {
      const { data: o } = await sb.from("orders").select("status,product_name").eq("workspace_id", ws).eq("id", p.orderId).maybeSingle();
      if (o?.status !== "pendente") return;
      item = o.product_name || "conteúdo";
    } else {
      const { data: of } = await sb.from("offers").select("*").eq("id", p.offerId).maybeSingle();
      if (!of || !["PRESENTED", "NEGOTIATING"].includes(of.offer_status) || of.order_id || of.recovery_sent_at || Date.parse(of.expiration_date) < Date.now()) return;
      const { count } = await sb.from("orders").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("lead_id", lead.id).gte("created_at", of.created_at);
      if (count) return; // comprou outra coisa depois
      const { data: cv } = await sb.from("conversations").select("last_message_at").eq("workspace_id", ws).eq("lead_id", lead.id).maybeSingle();
      if (cv?.last_message_at && Date.now() - Date.parse(cv.last_message_at) < 3_600_000) return; // conversa em andamento
      item = (of.items || []).map((i: any) => i.name).join(" + ") || "conteúdo";
      offerId = of.id;
      await sb.from("offers").update({ recovery_sent_at: new Date().toISOString() }).eq("id", of.id);
    }
    await send(bot, lead, { text: recoveryText(rules, p.kind === "pagamento" ? "pagamento" : "oferta", item, lead.name) });
    await event(ws, lead.id, offerId, "RETOMADA", "reminder", null, null, { tipo: p.kind, item });
  }
  if (j.kind === "apagar") {
    const bot = await getBot(p.botId); if (!bot) return;
    if (bot.platform === "telegram") await tgCall(bot, "deleteMessage", { chat_id: p.chatId, message_id: p.messageId });
  }
  if (j.kind === "post") await runPost(ws, p.id, p.manual ? `manual-${j.id}` : undefined);
  if (j.kind === "mailing") await runMailing(ws, p.id, `manual-${j.id}`);
}

// ---------------------------------------------------------------- assinaturas
async function subscriptions(count: (k: string) => void) {
  const now = Date.now();
  const { data: subs } = await sb.from("subscriptions").select("*").eq("status", "ativa").lte("expires_at", new Date(now + 15 * DAY).toISOString()).limit(100);
  for (const s of subs || []) {
    const { data: plan } = await sb.from("products").select("*").eq("workspace_id", s.workspace_id).eq("id", s.product_id).maybeSingle();
    const exp = new Date(s.expires_at).getTime();
    const cfg = plan?.expiry || {};
    const { lead, bot } = await leadAndBot(s.workspace_id, s.lead_id);
    if (!lead || !bot) continue;
    const price = plan ? Math.round(plan.price_cents * (1 - Number(cfg.discount || 0) / 100)) : 0;
    const renewBtn = plan ? [{ label: `🔁 Renovar ${plan.name} — ${brl(price)}`, data: `p:${plan.id}:${Number(cfg.discount || 0)}` }] : [];
    if (cfg.on && !s.warned_at && now >= exp - Number(cfg.before || 3) * DAY && now < exp) {
      const dias = String(Math.max(1, Math.ceil((exp - now) / DAY)));
      await send(bot, lead, { text: fill(cfg.text || "Seu acesso vence em {dias_restantes} dias.", lead, { dias_restantes: dias }), buttons: renewBtn });
      await sb.from("subscriptions").update({ warned_at: new Date().toISOString() }).eq("id", s.id); count("aviso_vencimento");
    }
    if (now >= exp) {
      if (s.chat_id && bot.platform === "telegram") {
        await tgCall(bot, "banChatMember", { chat_id: s.chat_id, user_id: Number(lead.chat_id), until_date: Math.floor(now / 1000) + 60 });
        await tgCall(bot, "unbanChatMember", { chat_id: s.chat_id, user_id: Number(lead.chat_id), only_if_banned: true });
      } else if (s.chat_id && bot.platform === "whatsapp") {
        if (bot.instance === "ext") await sb.from("wa_outbox").insert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: lead.chat_id, payload: { removeFrom: s.chat_id } });
        else await evo(bot.workspace_id, `/group/updateParticipant/${bot.instance}?groupJid=${encodeURIComponent(s.chat_id)}`, { action: "remove", participants: [lead.chat_id.replace(/@.*/, "")] }).catch(() => null);
      }
      await sb.from("subscriptions").update({ status: "expirada" }).eq("id", s.id);
      await send(bot, lead, { text: `Seu acesso ao ${plan?.name || "plano"} venceu. Quer voltar? 👇`, buttons: renewBtn }); count("expirou");
    }
  }
  // win-back: assinaturas expiradas há N dias
  const { data: olds } = await sb.from("subscriptions").select("*").eq("status", "expirada").is("winback_at", null).gte("expires_at", new Date(now - 60 * DAY).toISOString()).limit(50);
  for (const s of olds || []) {
    const { data: plan } = await sb.from("products").select("*").eq("workspace_id", s.workspace_id).eq("id", s.product_id).maybeSingle();
    const wb = Number(plan?.expiry?.winback || 0);
    if (!plan?.expiry?.on || !wb || now < new Date(s.expires_at).getTime() + wb * DAY) continue;
    const { lead, bot } = await leadAndBot(s.workspace_id, s.lead_id); if (!lead || !bot) continue;
    const d = Number(plan.expiry.discount || 0);
    await send(bot, lead, { text: fill("{primeiro_nome}, sentimos sua falta! Volte hoje" + (d ? ` com **${d}% OFF**` : "") + " 👇", lead), buttons: productButtons([plan], d) });
    await sb.from("subscriptions").update({ winback_at: new Date().toISOString() }).eq("id", s.id); count("winback");
  }
}

// ---------------------------------------------------------------- posts e mailings
function slotKey(p: any, now = new Date()): string | null {
  const when = p.scheduled_at ? new Date(p.scheduled_at) : null;
  if (!when || when.getTime() > now.getTime()) return null;
  const r = p.recurrence;
  if (!r) return "unico";
  if (r.end === "data" && r.endDate && now > new Date(r.endDate + "T23:59:59-03:00")) return null;
  const br = new Date(now.getTime() - 3 * 3_600_000); // horário de Brasília
  const day = br.toISOString().slice(0, 10);
  if (r.mode === "horas") { const n = Math.floor((now.getTime() - when.getTime()) / (Number(r.every || 6) * 3_600_000)); return `h${n}`; }
  const [hh, mm] = String(r.hour || "20:00").split(":").map(Number);
  if (br.getUTCHours() * 60 + br.getUTCMinutes() < hh * 60 + mm) return null;
  if (r.mode === "semana" && !(r.days || []).includes(br.getUTCDay())) return null;
  return `d${day}`;
}
async function scheduled(count: (k: string) => void) {
  const { data: posts } = await sb.from("posts").select("*").eq("status", "agendado").lte("scheduled_at", new Date().toISOString()).limit(50);
  for (const p of posts || []) {
    const key = slotKey(p); if (!key) continue;
    if (p.recurrence?.end === "n") { const { count: c } = await sb.from("runs").select("*", { count: "exact", head: true }).eq("workspace_id", p.workspace_id).eq("kind", "post").eq("ref_id", p.id); if ((c || 0) >= Number(p.recurrence.endN || 10)) continue; }
    if (await runPost(p.workspace_id, p.id, key)) count("post");
  }
  const { data: mails } = await sb.from("mailings").select("*").in("status", ["agendado", "na_fila"]).lte("scheduled_at", new Date().toISOString()).limit(10);
  for (const m of mails || []) if (await runMailing(m.workspace_id, m.id, "unico")) count("mailing");
}
async function claimRun(ws: string, kind: string, ref: string, key: string) {
  const { error } = await sb.from("runs").insert({ workspace_id: ws, kind, ref_id: ref, run_key: key, status: "enviando" });
  return !error; // já existe = já rodou
}
async function botForChat(ws: string, chatId: string): Promise<Bot | null> {
  const { data } = await sb.from("bot_chats").select("bot_id").eq("workspace_id", ws).eq("chat_id", chatId).limit(1).maybeSingle();
  return data ? getBot(data.bot_id) : null;
}
async function runPost(ws: string, postId: string, key?: string) {
  const { data: p } = await sb.from("posts").select("*").eq("workspace_id", ws).eq("id", postId).maybeSingle();
  if (!p) return false;
  const runKey = key || "unico";
  if (!(await claimRun(ws, "post", postId, runKey))) return false;
  const { data: state } = await sb.from("workspaces").select("state").eq("id", ws).maybeSingle();
  const full = (state?.state?.posts || []).find((x: any) => x.id === postId) || {};
  const { data: dests } = await sb.from("destinations").select("*").eq("workspace_id", ws).in("id", p.destinations || []);
  let sent = 0, failed = 0; const media = await mediaUrls(ws, full.media || []);
  const buttons = (full.buttons || []).filter((b: any) => b.label && b.url).map((b: any) => ({ label: b.label, url: b.url }));
  for (const d of dests || []) {
    if (!d.chat_id) { failed++; continue; }
    const bot = await botForChat(ws, d.chat_id); if (!bot) { failed++; continue; }
    try {
      let msgId: number | undefined;
      if (bot.platform === "telegram") {
        if (p.kind === "enquete") {
          const r = await tgCall(bot, "sendPoll", { chat_id: d.chat_id, question: (full.question || p.title || "Enquete").slice(0, 300), options: (full.poll || []).filter(Boolean).slice(0, 10).map((t: string) => ({ text: t.slice(0, 100) })), is_anonymous: true });
          msgId = r?.result?.message_id; if (p.text) await tgCall(bot, "sendMessage", { chat_id: d.chat_id, text: toTelegramHtml(p.text), parse_mode: "HTML" });
        } else {
          const kb = buttons.length ? { inline_keyboard: buttons.map((b: any) => [{ text: b.label, url: b.url }]) } : undefined;
          let r;
          if (media.length === 1) { const m = media[0]; const meth = m.type === "video" ? "sendVideo" : m.type === "foto" ? "sendPhoto" : m.type === "gif" ? "sendAnimation" : "sendDocument"; r = await tgCall(bot, meth, { chat_id: d.chat_id, [meth.replace("send", "").toLowerCase()]: m.url, caption: toTelegramHtml(p.text || ""), parse_mode: "HTML", reply_markup: kb }); }
          else { if (media.length > 1) await tgCall(bot, "sendMediaGroup", { chat_id: d.chat_id, media: media.slice(0, 10).map((m) => ({ type: m.type === "video" ? "video" : m.type === "foto" ? "photo" : "document", media: m.url })) }); r = await tgCall(bot, "sendMessage", { chat_id: d.chat_id, text: toTelegramHtml(p.text || " "), parse_mode: "HTML", reply_markup: kb }); }
          msgId = r?.result?.message_id;
        }
        if (p.auto_delete_hours && msgId) await sb.from("jobs").insert({ workspace_id: ws, kind: "apagar", run_at: new Date(Date.now() + p.auto_delete_hours * 3_600_000).toISOString(), payload: { botId: bot.id, chatId: d.chat_id, messageId: msgId } });
      } else {
        await waRaw(bot, d.chat_id, p.text || p.title);
      }
      sent++;
    } catch { failed++; }
  }
  await sb.from("runs").update({ status: failed && !sent ? "erro" : "enviado", sent, failed, detail: failed ? "Destino sem canal vinculado ou bot sem permissão" : null }).eq("workspace_id", ws).eq("kind", "post").eq("ref_id", postId).eq("run_key", runKey);
  return true;
}
async function runMailing(ws: string, id: string, key: string) {
  const { data: m } = await sb.from("mailings").select("*").eq("workspace_id", ws).eq("id", id).maybeSingle();
  if (!m || !(await claimRun(ws, "mailing", id, key))) return false;
  const { data: state } = await sb.from("workspaces").select("state").eq("id", ws).maybeSingle();
  const full = (state?.state?.mailings || []).find((x: any) => x.id === id) || {};
  const { products } = await getAgent(ws, m.agent_id);
  const btnRef = full.buttons?.[0]?.ref as string | undefined; // "plan:<id>" | "pack:<id>"
  const offer = btnRef ? products.find((p) => p.id === btnRef.split(":")[1]) : null;
  const buttons = offer ? productButtons([offer]).map((b) => ({ ...b, data: b.data + ":mailing" })) : [];
  let sent = 0, failed = 0;
  if (m.mode === "broadcast") {
    const { data: dests } = await sb.from("destinations").select("*").eq("workspace_id", ws).in("id", full.channels || []);
    for (const d of dests || []) {
      const bot = d.chat_id ? await botForChat(ws, d.chat_id) : null; if (!bot) { failed++; continue; }
      if (bot.platform === "telegram") await tgCall(bot, "sendMessage", { chat_id: d.chat_id, text: toTelegramHtml(m.text || ""), parse_mode: "HTML", reply_markup: offer ? { inline_keyboard: [[{ text: buttons[0].label, url: `https://t.me/${bot.username}?start=m_${id}` }]] } : undefined });
      else await waRaw(bot, d.chat_id, m.text);
      sent++;
    }
  } else {
    let q = sb.from("leads").select("*").eq("workspace_id", ws).eq("agent_id", m.agent_id).eq("origin", "bot").eq("blocked", false);
    const { data: leads } = await q.limit(500);
    const { data: paid } = await sb.from("orders").select("lead_id,status").eq("workspace_id", ws).eq("agent_id", m.agent_id).eq("origin", "bot");
    const buyers = new Set((paid || []).filter((o) => o.status === "pago").map((o) => o.lead_id));
    const pend = new Set((paid || []).filter((o) => o.status === "pendente").map((o) => o.lead_id));
    const seg = m.segment || "todos";
    const target = (leads || []).filter((l) => seg === "todos" || (seg === "nao_comprou" && !buyers.has(l.id)) || (seg === "compradores" && buyers.has(l.id)) || (seg === "pix_pendente" && pend.has(l.id)) || (seg === "inativos" && new Date(l.last_seen).getTime() < Date.now() - 15 * DAY));
    const media = await mediaUrls(ws, full.media || []);
    for (const l of target) {
      const bot = await getBot(l.bot_id); if (!bot) { failed++; continue; }
      try { await send(bot, l as Lead, { text: fill(m.text || "", l, { produto: offer?.name || "" }), media, buttons }); sent++; } catch { failed++; }
      await new Promise((r) => setTimeout(r, 60)); // respeita limites de envio
    }
  }
  await sb.from("runs").update({ status: "enviado", sent, failed }).eq("workspace_id", ws).eq("kind", "mailing").eq("ref_id", id).eq("run_key", key);
  await sb.from("mailings").update({ status: "enviado", delivered: sent, recipients: sent + failed }).eq("workspace_id", ws).eq("id", id);
  return true;
}

// Entregas que falharam (ou travaram) são reenviadas sozinhas, até 5 tentativas, sem duplicar.
async function retryDeliveries(count: (k: string) => void) {
  const stuck = new Date(Date.now() - 5 * 60_000).toISOString();
  await sb.from("deliveries").update({ status: "falhou", last_error: "travou no envio" }).eq("status", "enviando").lt("updated_at", stuck);
  const { data } = await sb.from("deliveries").select("workspace_id,order_id,lead_id").eq("status", "falhou").lt("attempts", 5)
    .lt("updated_at", new Date(Date.now() - 2 * 60_000).toISOString()).limit(20);
  const seen = new Set<string>();
  for (const d of data || []) {
    const k = d.workspace_id + d.order_id; if (seen.has(k)) continue; seen.add(k);
    const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", d.workspace_id).eq("id", d.lead_id).maybeSingle();
    const bot = lead?.bot_id ? await getBot(lead.bot_id) : null;
    if (lead && bot) { const r = await runDeliveries(d.workspace_id, d.order_id, bot, lead as Lead); if (r.ok) count("entrega_reenviada"); }
  }
}

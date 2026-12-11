// WhatsApp direto, sem API: a extensão do Chrome roda dentro do WhatsApp Web do cliente.
//   POST /motor/waext  { token, op, ... }
//   op=hello  { me:{id,name}, groups:[{id,name}] }   → marca o número como conectado
//   op=msg    { from, name, text, keyword }           → mensagem recebida de um contato
//   op=mine   { chat, text }                          → o dono respondeu à mão (pausa o bot nessa conversa)
//   op=poll   {}                                      → devolve as mensagens a enviar
//   op=ack    { results:[{id, ok, error}] }           → confirma o envio
import { sb, json, CORS, getBot, upsertLead, onStart, inbound, logMsg, Bot } from "./engine.ts";

async function claim(bot: Bot) {
  // reenvia o que ficou preso em "enviando" há mais de 3 minutos (navegador fechado no meio)
  await sb.from("wa_outbox").update({ status: "pendente" }).eq("bot_id", bot.id).eq("status", "enviando")
    .lt("sent_at", new Date(Date.now() - 180_000).toISOString());
  const { data } = await sb.from("wa_outbox").select("id, chat_id, payload").eq("bot_id", bot.id).eq("status", "pendente").order("id").limit(20);
  const ids = (data || []).map((x) => x.id);
  if (ids.length) await sb.from("wa_outbox").update({ status: "enviando", sent_at: new Date().toISOString() }).in("id", ids);
  return data || [];
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const b = await req.json().catch(() => ({}));
  const token = String(b.token || "").trim();
  if (token.length < 20) return json({ error: "Código de conexão inválido." }, 401);
  const { data: t } = await sb.from("bot_tokens").select("bot_id").eq("token", token).maybeSingle();
  const bot = t ? await getBot(t.bot_id) : null;
  if (!bot || bot.instance !== "ext") return json({ error: "Código de conexão não encontrado. Gere outro no painel." }, 401);
  const now = new Date().toISOString();
  try {
    switch (b.op) {
      case "hello": {
        await sb.from("bots").update({ status: "ativo", last_error: null, last_seen: now,
          username: String(b.me?.id || "").replace(/@.*/, "") || null, display_name: b.me?.name || "WhatsApp (extensão)" }).eq("id", bot.id);
        for (const g of (Array.isArray(b.groups) ? b.groups : []).slice(0, 300)) {
          if (!g?.id) continue;
          await sb.from("bot_chats").upsert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: g.id, title: g.name || g.id, type: "group", is_admin: !!g.admin, can_invite: !!g.admin, members: g.size ?? null, updated_at: now });
        }
        return json({ ok: true, agent: bot.agent_id });
      }
      case "msg": {
        const from = String(b.from || ""); const text = String(b.text || "").slice(0, 4000);
        if (!from || from.endsWith("@g.us") || from.endsWith("@broadcast") || from.endsWith("@newsletter")) return json({ ok: true, out: [] });
        const { data: known } = await sb.from("leads").select("id").eq("workspace_id", bot.workspace_id).eq("bot_id", bot.id).eq("chat_id", from).maybeSingle();
        const kw = String(b.keyword || "").trim().toLowerCase();
        if (!known && kw && !text.toLowerCase().includes(kw)) return json({ ok: true, ignored: true, out: [] });
        const ref = (text.match(/trk_[a-z0-9]+/i) || [])[0];
        const lead = await upsertLead(bot, from, String(b.name || "") || from.replace(/@.*/, ""), undefined, ref);
        const extId = b.msgId ? `wa:${String(b.msgId).slice(0, 120)}` : null;
        if (!known) { if (await logMsg(lead, "lead", text || "(início)", extId, b.type || "text") !== "dup") await onStart(bot, lead, text); }
        else if (text) await inbound(bot, lead, text, extId, b.type || "text");
        await sb.from("bots").update({ last_seen: now, status: "ativo" }).eq("id", bot.id);
        return json({ ok: true, out: await claim(bot) });
      }
      case "mine": {
        const chat = String(b.chat || "");
        const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", bot.workspace_id).eq("bot_id", bot.id).eq("chat_id", chat).maybeSingle();
        if (lead) {
          await logMsg(lead as any, "humano", String(b.text || "").slice(0, 4000));
          await sb.from("conversations").update({ handler: "humano", updated_at: now }).eq("workspace_id", bot.workspace_id).eq("lead_id", lead.id);
        }
        return json({ ok: true });
      }
      case "poll": {
        await sb.from("bots").update({ last_seen: now, status: "ativo" }).eq("id", bot.id);
        return json({ ok: true, out: await claim(bot) });
      }
      case "ack": {
        for (const r of (Array.isArray(b.results) ? b.results : []).slice(0, 50)) {
          if (r.ok && r.msgId) { // arquivo de uma entrega: guarda o id da mensagem do WhatsApp
            const { data: ob } = await sb.from("wa_outbox").select("payload").eq("id", r.id).eq("bot_id", bot.id).maybeSingle();
            if (ob?.payload?.deliveryId) await sb.from("deliveries").update({ external_message_id: `wa:${String(r.msgId).slice(0, 120)}` }).eq("id", ob.payload.deliveryId);
          }
          await sb.from("wa_outbox").update(r.ok ? { status: "enviado", error: null, sent_at: now } : { status: "erro", error: String(r.error || "falha").slice(0, 300) })
            .eq("id", r.id).eq("bot_id", bot.id);
        }
        return json({ ok: true });
      }
      default: return json({ error: "op desconhecida" }, 400);
    }
  } catch (e) { console.error("waext", b.op, e); return json({ error: (e as Error).message }, 500); }
};

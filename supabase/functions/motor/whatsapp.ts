// Webhook da Evolution API (WhatsApp não oficial): .../functions/v1/whatsapp?bot=<id>&s=<segredo>
import { sb, getBot, upsertLead, onStart, inbound, logMsg, json } from "./engine.ts";
import { onEvolutionStatus } from "./delivery.ts";

export const handler = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const bot = await getBot(url.searchParams.get("bot") || "");
  if (!bot || bot.platform !== "whatsapp") return json({ ok: false }, 404);
  if (url.searchParams.get("s") !== bot.webhook_secret) return json({ ok: false }, 401);
  const ev = await req.json().catch(() => ({}));
  const event = String(ev.event || "").toLowerCase().replace(/_/g, ".");
  try {
    if (event === "connection.update") {
      const st = ev.data?.state;
      await sb.from("bots").update({ status: st === "open" ? "ativo" : st === "connecting" ? "conectando" : "desconectado", last_error: null }).eq("id", bot.id);
      return json({ ok: true });
    }
    if (event === "messages.update") { // status das mensagens enviadas (Delivery Engine: enviado / entregue / lido)
      for (const u of (Array.isArray(ev.data) ? ev.data : [ev.data]).slice(0, 50)) {
        const id = u?.keyId || u?.key?.id; const st = u?.status || u?.update?.status;
        if (id && st && (u?.fromMe ?? u?.key?.fromMe ?? true)) await onEvolutionStatus(bot.workspace_id, String(id), String(st));
      }
      return json({ ok: true });
    }
    if (event === "messages.upsert") {
      const d = Array.isArray(ev.data) ? ev.data[0] : ev.data;
      const jid: string = d?.key?.remoteJid || "";
      if (!d || d.key?.fromMe || jid.endsWith("@g.us") || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) return json({ ok: true });
      const msg = d.message || {};
      const text: string = msg.conversation || msg.extendedTextMessage?.text || msg.imageMessage?.caption || msg.buttonsResponseMessage?.selectedButtonId ||
        msg.listResponseMessage?.singleSelectReply?.selectedRowId || "";
      const { data: known } = await sb.from("leads").select("id").eq("workspace_id", bot.workspace_id).eq("bot_id", bot.id).eq("chat_id", jid).maybeSingle();
      const ref = (text.match(/trk_[a-z0-9]+/i) || [])[0];
      const lead = await upsertLead(bot, jid, d.pushName || jid.replace(/@.*/, ""), undefined, ref);
      const extId = d.key?.id ? `wa:${d.key.id}` : null;
      if (!known) { if (await logMsg(lead, "lead", text || "(início)", extId) !== "dup") await onStart(bot, lead, text); }
      else if (text) await inbound(bot, lead, text, extId);
    }
  } catch (e) { console.error("whatsapp webhook", e); }
  return json({ ok: true });
};

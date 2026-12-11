// Webhook do Telegram: https://<projeto>.supabase.co/functions/v1/telegram?bot=<id>
import { sb, getBot, upsertLead, onStart, inbound, onData, tgCall, logMsg, json } from "./engine.ts";

export const handler = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const bot = await getBot(url.searchParams.get("bot") || "");
  if (!bot || bot.platform !== "telegram") return json({ ok: false }, 404);
  if (req.headers.get("x-telegram-bot-api-secret-token") !== bot.webhook_secret) return json({ ok: false }, 401);
  const u = await req.json().catch(() => ({}));
  try {
    // bot virou admin (ou saiu) de um canal/grupo → registra para o painel vincular
    if (u.my_chat_member) {
      const c = u.my_chat_member.chat, st = u.my_chat_member.new_chat_member;
      if (c.type !== "private") {
        const isAdmin = st.status === "administrator";
        if (["left", "kicked"].includes(st.status)) await sb.from("bot_chats").delete().eq("bot_id", bot.id).eq("chat_id", String(c.id));
        else {
          const cnt = await tgCall(bot, "getChatMemberCount", { chat_id: c.id });
          await sb.from("bot_chats").upsert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: String(c.id), title: c.title, type: c.type, is_admin: isAdmin,
            can_invite: !!(st.can_invite_users), members: cnt?.result ?? null, updated_at: new Date().toISOString() });
        }
      }
      return json({ ok: true });
    }
    if (u.callback_query) {
      const q = u.callback_query, from = q.from;
      await tgCall(bot, "answerCallbackQuery", { callback_query_id: q.id });
      const lead = await upsertLead(bot, String(q.message?.chat?.id ?? from.id), [from.first_name, from.last_name].filter(Boolean).join(" "), from.username);
      await onData(bot, lead, q.data || "");
      return json({ ok: true });
    }
    const m = u.message;
    if (m && m.chat?.type === "private") {
      const from = m.from;
      const text: string = m.text || m.caption || "";
      const payload = text.startsWith("/start") ? text.split(" ")[1] : undefined;
      const lead = await upsertLead(bot, String(m.chat.id), [from.first_name, from.last_name].filter(Boolean).join(" "), from.username, payload);
      const extId = `tg:${m.chat.id}:${m.message_id}`;
      if (text.startsWith("/start")) {
        if (await logMsg(lead, "lead", "/start", extId) !== "dup") await onStart(bot, lead);
      } else if (text) await inbound(bot, lead, text, extId);
    }
  } catch (e) { console.error("telegram webhook", e); }
  return json({ ok: true }); // sempre 200 para o Telegram não reenviar
};

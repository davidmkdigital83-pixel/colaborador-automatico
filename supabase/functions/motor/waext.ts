// WhatsApp direto, sem API: a extensão do Chrome roda dentro do WhatsApp Web do cliente.
//   POST /motor/waext  { token, op, ... }
//   op=hello  { me:{id,name}, groups:[{id,name}] }   → marca o número como conectado
//   op=msg    { from, name, text, keyword }           → mensagem recebida de um contato
//   op=mine   { chat, text }                          → o dono respondeu à mão (pausa o bot nessa conversa)
//   op=poll   {}                                      → devolve as mensagens a enviar
//   op=ack    { results:[{id, ok, error}] }           → confirma o envio
import { sb, json, CORS, getBot, upsertLead, onStart, inbound, logMsg, Bot } from "./engine.ts";
import { onExtAck, onMessageAck } from "./delivery.ts";
import { transcribe } from "./audio.ts";

async function claim(bot: Bot) {
  // ficou preso em "enviando" há mais de 3 minutos (navegador fechado no meio):
  //  - mensagem comum: volta para a fila (como antes);
  //  - arquivo de entrega: NÃO reenvia no escuro — pede para a extensão procurar a marca na conversa antes.
  const old = new Date(Date.now() - 180_000).toISOString();
  const { data: stuck } = await sb.from("wa_outbox").select("id, chat_id, payload").eq("bot_id", bot.id).eq("status", "enviando").lt("sent_at", old).limit(50);
  for (const ob of stuck || []) {
    const did = ob.payload?.deliveryId;
    if (!did) { await sb.from("wa_outbox").update({ status: "pendente" }).eq("id", ob.id).eq("status", "enviando"); continue; }
    const { data: moved } = await sb.from("wa_outbox").update({ status: "verificar" }).eq("id", ob.id).eq("status", "enviando").select("id");
    if (!moved?.length) continue;
    await sb.from("deliveries").update({ state: "UNKNOWN", last_error: "sem_confirmacao_da_extensao" }).eq("id", did).eq("state", "ACCEPTED");
    await sb.from("wa_outbox").insert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: ob.chat_id, payload: { verify: { deliveryId: did, marker: ob.payload.caption || "" } } });
  }
  // texto de conversa parado há mais de 10 min (navegador fechado) fica fora de contexto: não é enviado depois.
  // Arquivos de entrega, Pix e convites continuam valendo.
  const stale = new Date(Date.now() - 600_000).toISOString();
  const { data: aged } = await sb.from("wa_outbox").select("id, payload").eq("bot_id", bot.id).eq("status", "pendente").lt("created_at", stale).limit(50);
  const drop = (aged || []).filter((o) => !o.payload?.deliveryId && !o.payload?.inviteGroup && !o.payload?.removeFrom && !o.payload?.verify && !o.payload?.photoBase64 && !/^(00020|PIX-DE-TESTE)/.test(String(o.payload?.text || ""))).map((o) => o.id);
  if (drop.length) await sb.from("wa_outbox").update({ status: "descartado", error: "fora_de_contexto: ficou mais de 10 min sem a extensão online" }).in("id", drop).eq("status", "pendente");
  const { data } = await sb.from("wa_outbox").select("id, chat_id, payload").eq("bot_id", bot.id).eq("status", "pendente").order("id").limit(20);
  const ids = (data || []).map((x) => x.id);
  if (!ids.length) return [];
  // atômico: só devolve o que ESTA chamada conseguiu marcar (poll e msg simultâneos não enviam a mesma mensagem 2 vezes)
  const { data: got } = await sb.from("wa_outbox").update({ status: "enviando", sent_at: new Date().toISOString() }).in("id", ids).eq("status", "pendente").select("id");
  const mineIds = new Set((got || []).map((x) => x.id));
  return (data || []).filter((x) => mineIds.has(x.id));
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
        const from = String(b.from || ""); let text = String(b.text || "").slice(0, 4000);
        if (!from || from.endsWith("@g.us") || from.endsWith("@broadcast") || from.endsWith("@newsletter")) return json({ ok: true, out: [] });
        const { data: known } = await sb.from("leads").select("id").eq("workspace_id", bot.workspace_id).eq("bot_id", bot.id).eq("chat_id", from).maybeSingle();
        const kw = String(b.keyword || "").trim().toLowerCase();
        // quem entra: palavra de início (se configurada) ou, sem ela, todo contato NOVO — anúncio sempre entra;
        // contato salvo na agenda ou conversa antiga (amigos, clientes de antes) não é atendido pelo bot
        if (!known && !b.fromAd) {
          if (kw && !text.toLowerCase().includes(kw)) return json({ ok: true, ignored: "sem_palavra", out: [] });
          if (!kw && b.onlyNew !== false && (b.isContact || b.hasHistory)) return json({ ok: true, ignored: b.isContact ? "contato_salvo" : "conversa_antiga", out: [] });
        }
        // áudio: transcreve para a IA entender (sem transcrição, segue o aviso "(enviou um áudio)")
        if (b.audio && (b.type === "ptt" || b.type === "audio")) {
          const said = await transcribe(bot.workspace_id, String(b.audio)).catch(() => null);
          if (said) text = `(áudio) ${said}`.slice(0, 4000);
        } else if ((b.type === "ptt" || b.type === "audio") && Number(b.audioSecs || 0) > 180) text = "(enviou um áudio longo, de mais de 3 minutos)";
        const ref = (text.match(/trk_[a-z0-9]+/i) || [])[0];
        const lead = await upsertLead(bot, from, String(b.name || "") || from.replace(/@.*/, ""), undefined, ref);
        if (!known && b.fromAd) await sb.from("leads").update({ source: "anuncio" }).eq("workspace_id", bot.workspace_id).eq("id", lead.id).in("source", ["organic", "direto", ""]).then(() => {}, () => {});
        if (!known && b.fromAd) (lead as any).source = "anuncio";
        const extId = b.msgId ? `wa:${String(b.msgId).slice(0, 120)}` : null;
        if (!known) { if (await logMsg(lead, "lead", text || "(início)", extId, b.type || "text") !== "dup") await onStart(bot, lead, text); }
        else if (text) await inbound(bot, lead, text, extId, b.type || "text");
        await sb.from("bots").update({ last_seen: now, status: "ativo" }).eq("id", bot.id);
        return json({ ok: true, out: await claim(bot) });
      }
      case "mine": {
        const chat = String(b.chat || "");
        // legenda só com caracteres invisíveis = marca de entrega do próprio sistema, não resposta do dono
        const visible = String(b.text || "").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\s]/g, "");
        if (!visible) return json({ ok: true, ignored: "marca_do_sistema" });
        const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", bot.workspace_id).eq("bot_id", bot.id).eq("chat_id", chat).maybeSingle();
        if (lead) {
          await logMsg(lead as any, "humano", String(b.text || "").slice(0, 4000));
          await sb.from("conversations").update({ handler: "humano", updated_at: now }).eq("workspace_id", bot.workspace_id).eq("lead_id", lead.id);
        }
        return json({ ok: true });
      }
      case "poll": {
        await sb.from("bots").update({ last_seen: now, status: "ativo" }).eq("id", bot.id);
        // espera longa (até ~20 s): a extensão pergunta de novo assim que recebe a resposta, sem depender de timer
        // (o Chrome atrasa timers de abas em segundo plano para 1 vez por minuto)
        const until = Date.now() + (b.wait ? 20_000 : 0);
        let out = await claim(bot);
        while (!out.length && Date.now() < until) { await new Promise((r) => setTimeout(r, 700)); out = await claim(bot); }
        return json({ ok: true, out });
      }
      case "ack": {
        for (const r of (Array.isArray(b.results) ? b.results : []).slice(0, 50)) {
          const { data: cur } = await sb.from("wa_outbox").select("status").eq("id", r.id).eq("bot_id", bot.id).maybeSingle();
          if (!cur) continue;
          await sb.from("wa_outbox").update(r.ok ? { status: r.verified === false ? "nao_encontrado" : "enviado", error: null, sent_at: now } : { status: "erro", error: String(r.error || "falha").slice(0, 300) })
            .eq("id", r.id).eq("bot_id", bot.id);
          await onExtAck(bot, r.id, { ok: !!r.ok, msgId: r.msgId || null, error: r.error || null, verified: r.verified ?? null }); // Delivery Engine (estado do arquivo)
        }
        return json({ ok: true });
      }
      case "mack": { // confirmações do WhatsApp: 2 = entregue no aparelho, 3 = lido
        const n = await onMessageAck(bot.workspace_id, (Array.isArray(b.ids) ? b.ids : []).slice(0, 100).map(String), Number(b.ack || 0));
        return json({ ok: true, updated: n });
      }
      default: return json({ error: "op desconhecida" }, 400);
    }
  } catch (e) { console.error("waext", b.op, e); return json({ error: (e as Error).message }, 500); }
};

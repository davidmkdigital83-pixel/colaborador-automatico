// Ações do painel que precisam do servidor (exigem login do cliente)
import { sb, json, CORS, FN_URL, getBot, tgCall, evo, send, secrets, userWorkspace, getAgent, Lead } from "./engine.ts";
import { buildSystemPrompt, callModel } from "./ai.ts";
import { prepareDeliveries, runDeliveries } from "./content.ts";

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const ws = await userWorkspace(req);
  if (!ws) return json({ error: "Faça login novamente." }, 401);
  const { action, ...p } = await req.json().catch(() => ({}));
  try {
    switch (action) {
      // ---------- Telegram: conectar bot pelo token do @BotFather
      case "connect_telegram": {
        const token = String(p.token || "").trim();
        if (!/^\d+:[\w-]{30,}$/.test(token)) return json({ error: "Token inválido. Copie o token completo que o @BotFather enviou." }, 400);
        const me = await (await fetch(`https://api.telegram.org/bot${token}/getMe`)).json();
        if (!me.ok) return json({ error: "O Telegram recusou esse token. Confira no @BotFather." }, 400);
        const { data: dup } = await sb.from("bots").select("id, workspace_id").eq("platform", "telegram").eq("username", me.result.username).maybeSingle();
        if (dup && dup.workspace_id !== ws) return json({ error: "Este bot já está conectado em outra conta." }, 409);
        let botId = dup?.id;
        if (!botId) {
          const { data: b, error } = await sb.from("bots").insert({ workspace_id: ws, agent_id: p.agentId || null, platform: "telegram", username: me.result.username, display_name: me.result.first_name }).select().single();
          if (error) throw error; botId = b.id;
          await sb.from("bot_tokens").insert({ bot_id: botId, token });
        } else {
          await sb.from("bots").update({ agent_id: p.agentId || null, status: "ativo", last_error: null }).eq("id", botId);
          await sb.from("bot_tokens").update({ token }).eq("bot_id", botId);
        }
        const bot = (await getBot(botId))!;
        const hook = await tgCall(bot, "setWebhook", { url: `${FN_URL}/telegram?bot=${botId}`, secret_token: bot.webhook_secret, allowed_updates: ["message", "callback_query", "my_chat_member"], drop_pending_updates: true });
        if (!hook.ok) return json({ error: "Não consegui registrar o webhook no Telegram: " + hook.description }, 400);
        await tgCall(bot, "setMyCommands", { commands: [{ command: "start", description: "Começar" }] });
        return json({ botId, username: me.result.username, name: me.result.first_name });
      }
      case "link_agent": {
        await sb.from("bots").update({ agent_id: p.agentId }).eq("id", p.botId).eq("workspace_id", ws);
        return json({ ok: true });
      }
      case "disconnect": {
        const bot = await getBot(p.botId);
        if (!bot || bot.workspace_id !== ws) return json({ error: "Bot não encontrado" }, 404);
        if (bot.platform === "telegram") await tgCall(bot, "deleteWebhook", {});
        else if (bot.instance !== "ext") await evo(ws, `/instance/logout/${bot.instance}`, undefined, "DELETE").catch(() => null);
        await sb.from("bots").delete().eq("id", bot.id);
        return json({ ok: true });
      }
      case "bot_status": {
        const bot = await getBot(p.botId);
        if (!bot || bot.workspace_id !== ws) return json({ error: "Bot não encontrado" }, 404);
        if (bot.platform === "telegram") {
          const info = await tgCall(bot, "getWebhookInfo", {});
          return json({ ok: info.ok, pending: info.result?.pending_update_count, last_error: info.result?.last_error_message || null });
        }
        if (bot.instance === "ext") {
          const { data: row } = await sb.from("bots").select("last_seen").eq("id", bot.id).maybeSingle();
          const on = row?.last_seen && Date.now() - new Date(row.last_seen).getTime() < 120_000;
          return json({ ok: true, state: on ? "open" : "close", extension: true, last_seen: row?.last_seen || null });
        }
        const st = await evo(ws, `/instance/connectionState/${bot.instance}`, undefined, "GET");
        return json({ ok: true, state: st?.instance?.state || st?.state });
      }
      // ---------- WhatsApp direto, sem API (extensão do Chrome no WhatsApp Web)
      case "connect_waext": {
        const code = "ca" + Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, "0")).join("");
        const { data: b, error } = await sb.from("bots").insert({ workspace_id: ws, agent_id: p.agentId || null, platform: "whatsapp", instance: "ext", display_name: p.label || "WhatsApp (extensão)", status: "conectando" }).select().single();
        if (error) throw error;
        await sb.from("bot_tokens").insert({ bot_id: b.id, token: code });
        return json({ botId: b.id, code });
      }
      // ---------- WhatsApp não oficial (Evolution API)
      case "connect_whatsapp": {
        const s = await secrets(ws);
        if (!s.evolution_url || !s.evolution_key) return json({ error: "Configure a Evolution API em Integrações primeiro." }, 400);
        const instance = `ca_${ws.slice(0, 8)}_${Date.now().toString(36)}`;
        const { data: b, error } = await sb.from("bots").insert({ workspace_id: ws, agent_id: p.agentId || null, platform: "whatsapp", instance, display_name: p.label || "WhatsApp", status: "conectando" }).select().single();
        if (error) throw error;
        await sb.from("bot_tokens").insert({ bot_id: b.id });
        const bot = (await getBot(b.id))!;
        const hookUrl = `${FN_URL}/whatsapp?bot=${b.id}&s=${bot.webhook_secret}`;
        const created = await evo(ws, "/instance/create", { instanceName: instance, qrcode: true, integration: "WHATSAPP-BAILEYS",
          webhook: { url: hookUrl, byEvents: false, base64: false, events: ["MESSAGES_UPSERT", "CONNECTION_UPDATE"] } });
        if (created?.error || created?.status >= 400) {
          await sb.from("bots").delete().eq("id", b.id);
          return json({ error: "A Evolution API recusou: " + JSON.stringify(created?.response?.message || created?.error || created).slice(0, 200) }, 400);
        }
        await evo(ws, `/webhook/set/${instance}`, { webhook: { enabled: true, url: hookUrl, byEvents: false, base64: false, events: ["MESSAGES_UPSERT", "CONNECTION_UPDATE"] } }).catch(() => null);
        const qr = created?.qrcode?.base64 || (await evo(ws, `/instance/connect/${instance}`, undefined, "GET"))?.base64;
        return json({ botId: b.id, qr });
      }
      case "whatsapp_qr": {
        const bot = await getBot(p.botId);
        if (!bot || bot.workspace_id !== ws) return json({ error: "Bot não encontrado" }, 404);
        const st = await evo(ws, `/instance/connectionState/${bot.instance}`, undefined, "GET");
        const state = st?.instance?.state || st?.state;
        if (state === "open") { await sb.from("bots").update({ status: "ativo" }).eq("id", bot.id); return json({ state }); }
        const c = await evo(ws, `/instance/connect/${bot.instance}`, undefined, "GET");
        return json({ state, qr: c?.base64 });
      }
      case "whatsapp_groups": {
        const bot = await getBot(p.botId);
        if (!bot || bot.workspace_id !== ws) return json({ error: "Bot não encontrado" }, 404);
        const groups = await evo(ws, `/group/fetchAllGroups/${bot.instance}?getParticipants=false`, undefined, "GET");
        for (const g of Array.isArray(groups) ? groups : []) {
          await sb.from("bot_chats").upsert({ workspace_id: ws, bot_id: bot.id, chat_id: g.id, title: g.subject, type: "group", is_admin: true, can_invite: true, members: g.size ?? null, updated_at: new Date().toISOString() });
        }
        return json({ ok: true, count: Array.isArray(groups) ? groups.length : 0 });
      }
      // ---------- Conversas: resposta humana
      case "send_message": {
        const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", ws).eq("id", p.leadId).maybeSingle();
        if (!lead?.bot_id) return json({ error: "Conversa sem bot vinculado (dados de demonstração)." }, 400);
        const bot = await getBot(lead.bot_id);
        if (!bot) return json({ error: "Bot desconectado." }, 400);
        await send(bot, lead as Lead, { text: String(p.text || "").slice(0, 4000) }, "humano");
        return json({ ok: true });
      }
      // ---------- Testar o agente de IA com o modelo de verdade (nada é enviado ao cliente)
      case "ai_test": {
        const sec = await secrets(ws);
        if (!sec.openai_key) return json({ error: "Configure a chave da OpenAI em Integrações." }, 400);
        const { agent, products } = await getAgent(ws, String(p.agentId || ""));
        if (!agent) return json({ error: "Agente ainda não sincronizado. Aguarde alguns segundos e tente de novo." }, 404);
        const hist = (Array.isArray(p.history) ? p.history : []).slice(-20).map((m: any) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "").slice(0, 2000) }));
        const sys = buildSystemPrompt(agent, products, { name: p.leadName || "Ana Souza", source: "teste" }, p.channel === "telegram" ? "Telegram" : "WhatsApp", ["Esta é uma conversa de teste do dono do agente."]);
        const r = await callModel(sec.openai_key, sec.openai_model, sys, hist);
        if (!r.ok) return json({ error: "A OpenAI não respondeu: " + (r.error || r.status) }, 502);
        return json({ replies: r.replies, show_products: !!r.out.show_products, charge: r.out.charge || null, resend_pix: !!r.out.resend_pix, create_pix: r.out.create_pix || null, discount: Number(r.out.discount || 0), handoff: !!r.out.handoff, stage: r.out.stage || null });
      }
      // ---------- Redisparar a sequência de lembretes para quem entrou e não comprou
      case "refire_reminders": {
        const { agent } = await getAgent(ws, String(p.agentId || ""));
        const sends = agent?.flow?.lembrete?.sends || [];
        if (!agent || !sends.length) return json({ error: "Este agente não tem lembretes configurados." }, 400);
        const { data: leads } = await sb.from("leads").select("id,bot_id").eq("workspace_id", ws).eq("agent_id", agent.id).eq("origin", "bot").eq("blocked", false).limit(1000);
        const { data: buyers } = await sb.from("orders").select("lead_id").eq("workspace_id", ws).eq("agent_id", agent.id).eq("status", "pago");
        const paid = new Set((buyers || []).map((o) => o.lead_id));
        const unit = (u: string) => (u === "dia" ? 86_400_000 : u === "hora" ? 3_600_000 : 60_000);
        let n = 0;
        for (const l of leads || []) {
          if (paid.has(l.id) || !l.bot_id) continue;
          await sb.from("jobs").update({ status: "cancelado" }).eq("workspace_id", ws).eq("kind", "lembrete").eq("status", "pendente").eq("payload->>leadId", l.id);
          let t = Date.now() + 60_000 + n * 1500; // espaça os envios para não parecer disparo em massa
          const rows = sends.map((x: any, i: number) => { if (i > 0) t += (x.delay || 1) * unit(x.unit); return { workspace_id: ws, kind: "lembrete", run_at: new Date(t).toISOString(), payload: { leadId: l.id, botId: l.bot_id, idx: i } }; });
          await sb.from("jobs").insert(rows); n++;
        }
        return json({ ok: true, leads: n });
      }
      // ---------- Reenviar entregas de um pedido pago (só o que falhou ou ficou pendente; nunca duplica)
      case "redeliver": {
        const { data: o } = await sb.from("orders").select("id,status,lead_id").eq("workspace_id", ws).eq("id", String(p.orderId || "")).maybeSingle();
        if (!o) return json({ error: "Pedido não encontrado." }, 404);
        if (o.status !== "pago") return json({ error: "Só pedidos pagos podem ser entregues." }, 400);
        const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", ws).eq("id", o.lead_id).maybeSingle();
        const bot = lead?.bot_id ? await getBot(lead.bot_id) : null;
        if (!lead || !bot) return json({ error: "Cliente sem canal conectado." }, 400);
        await sb.from("deliveries").update({ attempts: 0 }).eq("workspace_id", ws).eq("order_id", o.id).eq("status", "falhou");
        await prepareDeliveries(ws, o.id, lead.id);
        return json({ ok: true, ...(await runDeliveries(ws, o.id, bot, lead as Lead)) });
      }
      // ---------- Testar chaves
      case "test_keys": {
        const s = await secrets(ws); const out: Record<string, string> = {};
        if (s.mp_access_token) { const r = await fetch("https://api.mercadopago.com/users/me", { headers: { Authorization: `Bearer ${s.mp_access_token}` } }); const j = await r.json(); out.mp = r.ok ? `ok (${j.nickname || j.email || j.id})` : `erro: ${j.message || r.status}`; }
        if (s.openai_key) { const r = await fetch("https://api.openai.com/v1/models", { headers: { Authorization: `Bearer ${s.openai_key}` } }); out.openai = r.ok ? "ok" : `erro ${r.status}`; }
        if (s.evolution_url) { try { const r = await fetch(`${s.evolution_url}/instance/fetchInstances`, { headers: { apikey: s.evolution_key || "" } }); out.evolution = r.ok ? "ok" : `erro ${r.status}`; } catch (e) { out.evolution = "sem resposta: " + (e as Error).message; } }
        return json(out);
      }
      // ---------- Publicar post / disparar mailing agora (coloca na fila)
      case "run_now": {
        await sb.from("jobs").insert({ workspace_id: ws, kind: p.kind === "mailing" ? "mailing" : "post", run_at: new Date().toISOString(), payload: { id: p.id, manual: true } });
        return json({ ok: true });
      }
      default: return json({ error: "ação desconhecida" }, 400);
    }
  } catch (e) { console.error("bot-admin", action, e); return json({ error: (e as Error).message }, 500); }
};

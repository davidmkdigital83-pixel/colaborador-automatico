// TESTES DA FASE 7 (Delivery Engine) — POST /motor/test-delivery {ws}  (cabeçalho x-cron-secret)
// Homologação: Pix "teste_…" (gateway simulado), webhook real, fulfill real, gatilho real (fila), orquestrador real
// e a rota real da extensão (/waext: poll/ack/mack) com bots de teste dedicados. Nada é cobrado nem enviado a WhatsApp de verdade.
import { sb, json, getBot, getAgent, upsertLead, conversation, getSession, Lead, Bot } from "./engine.ts";
import { handleNotification } from "./mp.ts";
import { handler as waext } from "./waext.ts";
import { createPayment } from "./payment_adapter.ts";
import { upsertOffer, rulesOf } from "./sales.ts";
import { dispatchOrder, retryDelivery, recoverExpired, sweepDeliveries, summary, testFaults, authorize, MAX_ATTEMPTS } from "./delivery.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const ws = String(b.ws || "");
  const run = crypto.randomUUID().slice(0, 6);
  const R: { n: number; test: string; pass: boolean; detail: unknown }[] = [];
  const t = async (n: number, test: string, fn: () => Promise<[boolean, unknown]>) => {
    try { const [pass, detail] = await fn(); R.push({ n, test, pass, detail }); } catch (e) { R.push({ n, test, pass: false, detail: "exceção: " + (e as Error).message + " " + ((e as Error).stack || "").split("\n")[1] }); }
  };

  // ---------- bots de teste dedicados (criados uma vez) + conteúdos de teste (arquivados: a IA não oferece)
  const ensureBot = async (instance: string, name: string) => {
    const { data: found } = await sb.from("bots").select("id").eq("workspace_id", ws).eq("display_name", name).maybeSingle();
    let id = found?.id;
    if (!id) { const { data } = await sb.from("bots").insert({ workspace_id: ws, agent_id: "ag_teste_gabi", platform: "whatsapp", instance, status: "ativo", display_name: name }).select("id").single(); id = data!.id; }
    let { data: tk } = await sb.from("bot_tokens").select("token").eq("bot_id", id).maybeSingle();
    if (!tk) { const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, ""); await sb.from("bot_tokens").insert({ bot_id: id, token, webhook_secret: crypto.randomUUID() }); tk = { token }; }
    return { bot: (await getBot(id))!, token: tk.token as string };
  };
  const EXT = await ensureBot("ext", "Teste Entrega F7 (extensão)");
  const EVO = await ensureBot("teste-evo", "Teste Entrega F7 (Evolution)");
  const { agent, products } = await getAgent(ws, "ag_teste_gabi");
  // fila do bot de teste começa limpa (só itens de teste de rodadas anteriores)
  await sb.from("wa_outbox").update({ status: "descartado" }).eq("bot_id", EXT.bot.id).in("status", ["pendente", "enviando", "verificar"]);
  const up = async (ext: "png" | "mp4", mime: string, body: Uint8Array) => {
    const path = `${ws}/teste-f7-${crypto.randomUUID()}.${ext}`;
    const { error } = await sb.storage.from("conteudo").upload(path, new Blob([body], { type: mime }), { contentType: mime });
    if (error) throw new Error("upload " + error.message);
    return path;
  };
  const mkContent = async (kind: string, name: string, path: string | null, mime: string | null, price: number) => {
    const { data, error } = await sb.from("contents").insert({ workspace_id: ws, agent_id: "ag_teste_gabi", kind, name: `[TESTE F7 ${run}] ${name}`, storage_path: path, mime, price_cents: price, min_price_cents: price, status: "arquivado" }).select("id").single();
    if (error) throw new Error("conteúdo " + error.message);
    return { id: "c:" + data.id, raw: data.id as string, name, kind, price_cents: price, min_cents: price };
  };
  const PHOTO = await mkContent("PHOTO", "foto", await up("png", "image/png", bytes(PNG)), "image/png", 1500);
  const VIDEO = await mkContent("VIDEO", "vídeo", await up("mp4", "video/mp4", crypto.getRandomValues(new Uint8Array(4096))), "video/mp4", 3000);
  const PHOTO2 = await mkContent("PHOTO", "foto 2", await up("png", "image/png", bytes(PNG)), "image/png", 1500);
  const PACK = await mkContent("PACK", "pack", null, null, 4000);
  await sb.from("content_pack_items").insert([{ workspace_id: ws, pack_id: PACK.raw, item_id: PHOTO.raw, position: 0 }, { workspace_id: ws, pack_id: PACK.raw, item_id: VIDEO.raw, position: 1 }]);

  // ---------- helpers
  const mkLead = async (bot: Bot) => { const l = await upsertLead(bot, `0007${Date.now().toString().slice(-6)}${crypto.getRandomValues(new Uint32Array(1))[0] % 100000}@c.us`, "Teste F7", undefined, undefined); await conversation(l); return l as Lead; };
  const gw = (pid: string, v: Record<string, unknown>) => sb.from("gateway_test_payments").update({ ...v, updated_at: new Date().toISOString() }).eq("payment_id", pid);
  const hook = (pid: string) => handleNotification(new Request(`https://teste.local/motor/mp-webhook?ws=${ws}`, { method: "POST", headers: { "Content-Type": "application/json", "x-request-id": crypto.randomUUID() },
    body: JSON.stringify({ type: "payment", data: { id: pid } }) }), { secretOverride: null });
  const order = async (bot: Bot, lead: Lead, items: any[], amount: number) => {
    const of = await upsertOffer(ws, lead.id, "ag_teste_gabi", items, items.reduce((a, i) => a + i.price_cents, 0), amount, "ACCEPTED", rulesOf({}));
    const r = await createPayment({ bot, lead, agent, products, s: await getSession(lead), queue: [], offerId: of.id, items, amount });
    if (!r.ok) throw new Error("createPayment " + r.error);
    return r.payment;
  };
  const pay = async (p: any, amount?: number) => { await gw(p.payment_id, { status: "approved", status_detail: "accredited", ...(amount ? { transaction_amount: amount } : {}) }); return hook(p.payment_id); };
  const deliv = async (orderId: string) => (await sb.from("deliveries").select("id,content_id,state,last_error,attempts,outbox_id,external_message_id,resend_count,next_attempt_at,failure_kind").eq("workspace_id", ws).eq("order_id", orderId).order("created_at")).data || [];
  const outbox = async (ids: string[]) => ids.length ? ((await sb.from("wa_outbox").select("id,status,payload").eq("workspace_id", ws).in("payload->>deliveryId", ids)).data || []) : [];
  const ext = async (body: Record<string, unknown>) => (await waext(new Request("https://teste.local/motor/waext", { method: "POST", body: JSON.stringify({ token: EXT.token, ...body }) }))).json();
  const poll = async () => ((await ext({ op: "poll" })).out || []) as any[];
  const stateOf = async (orderId: string) => (await sb.from("gabi_orders").select("order_state").eq("workspace_id", ws).eq("order_id", orderId).single()).data?.order_state;
  const due = (ids: string[]) => sb.from("deliveries").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).in("id", ids);

  // 1 — foto
  await t(1, "Entrega de uma foto após pagamento aprovado", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    await pay(p);
    const d1 = await deliv(p.order_id);
    const items = (await poll()).filter((o) => o.payload?.deliveryId === d1[0]?.id);
    const url = items[0]?.payload?.media?.[0]?.url || "";
    const fileOk = url ? (await fetch(url)).status : 0;
    await ext({ op: "ack", results: [{ id: items[0].id, ok: true, msgId: `true_${lead.chat_id}_F1` }] });
    const sent = (await deliv(p.order_id))[0].state;
    await ext({ op: "mack", ids: [`true_${lead.chat_id}_F1`], ack: 2 });
    const d2 = await deliv(p.order_id);
    const sum = await summary(ws, p.order_id);
    return [d1.length === 1 && d1[0].state === "ACCEPTED" && items.length === 1 && url.includes("/object/sign/") && fileOk === 200 && sent === "SENT" && d2[0].state === "DELIVERED" && sum.order_state === "DELIVERED" && /^prontinho/i.test(sum.say || ""),
      { apos_pagamento: d1.map((d) => d.state), fila_extensao: items.length, link_assinado: url.includes("/object/sign/"), download: fileOk, apos_confirmacao_envio: sent, apos_confirmacao_aparelho: d2[0].state, pedido: sum.order_state, gabi: sum.say }];
  });
  // 2 — vídeo
  await t(2, "Entrega de um vídeo após pagamento aprovado", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [VIDEO], 3000);
    await pay(p);
    const d = await deliv(p.order_id);
    const it = (await poll()).find((o) => o.payload?.deliveryId === d[0].id);
    await ext({ op: "ack", results: [{ id: it.id, ok: true, msgId: `true_${lead.chat_id}_V1` }] });
    await ext({ op: "mack", ids: [`true_${lead.chat_id}_V1`], ack: 3 });
    const d2 = await deliv(p.order_id);
    return [d[0].state === "ACCEPTED" && it.payload.media[0].type === "video" && d2[0].state === "READ" && (await stateOf(p.order_id)) === "DELIVERED",
      { tipo: it.payload.media[0].type, estado: d2[0].state, pedido: await stateOf(p.order_id) }];
  });
  // 3 — pack
  await t(3, "Entrega de pack com vários arquivos", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PACK], 4000);
    await pay(p);
    const d = await deliv(p.order_id);
    const its = (await poll()).filter((o) => d.some((x) => x.id === o.payload?.deliveryId));
    await ext({ op: "ack", results: its.map((o, i) => ({ id: o.id, ok: true, msgId: `true_${lead.chat_id}_P${i}` })) });
    const d2 = await deliv(p.order_id);
    const files = new Set(d.map((x) => x.content_id));
    return [d.length === 2 && files.has(PHOTO.raw) && files.has(VIDEO.raw) && its.length === 2 && d2.every((x) => x.state === "SENT") && (await stateOf(p.order_id)) === "SENT",
      { arquivos: d.length, fila: its.length, estados: d2.map((x) => x.state), pedido: await stateOf(p.order_id), obs: "SENT = enviado sem confirmação do aparelho (não vira DELIVERED sozinho)" }];
  });
  // 4 — pendente
  await t(4, "Tentativa de entrega com pagamento pendente", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    const r = await dispatchOrder(ws, p.order_id, { expectedLeadId: lead.id });
    const d = await deliv(p.order_id);
    return [!r.ok && r.reason === "pedido_nao_pago" && d.length === 0, { resultado: r.reason, entregas: d.length }];
  });
  // 5 — reembolsado
  await t(5, "Tentativa de entrega com pagamento reembolsado", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PACK], 4000);
    await pay(p);
    const before = await deliv(p.order_id);
    await gw(p.payment_id, { status: "refunded", status_detail: "refunded" }); await hook(p.payment_id);
    const d = await deliv(p.order_id);
    const ob = await outbox(before.map((x) => x.id));
    const polled = (await poll()).filter((o) => before.some((x) => x.id === o.payload?.deliveryId));
    const r = await dispatchOrder(ws, p.order_id, { expectedLeadId: lead.id });
    return [before.every((x) => x.state === "ACCEPTED") && d.every((x) => x.state === "FAILED" && x.last_error === "pagamento_revertido") && ob.every((o) => o.status === "cancelado") && polled.length === 0 && !r.ok && r.reason === "pagamento_reembolsado",
      { antes: before.map((x) => x.state), depois: d.map((x) => `${x.state}:${x.last_error}`), fila_extensao: ob.map((o) => o.status), extensao_recebeu: polled.length, nova_tentativa: r.reason }];
  });
  // 6 — webhook duplicado
  await t(6, "Webhook duplicado", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PACK], 4000);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    await Promise.all([...Array(5)].map(() => hook(p.payment_id)));
    const d = await deliv(p.order_id);
    const ob = await outbox(d.map((x) => x.id));
    return [d.length === 2 && ob.length === 2, { avisos: 5, arquivos: d.length, itens_na_fila: ob.length }];
  });
  // 7 — simultâneas
  await t(7, "Duas solicitações simultâneas", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", p.order_id); // pago sem disparar (simula a corrida)
    await sb.from("payments").update({ financial_status: "APPROVED" }).eq("mp_payment_id", p.payment_id);
    await Promise.all([...Array(6)].map(() => dispatchOrder(ws, p.order_id, { expectedLeadId: lead.id })).concat([hook(p.payment_id), hook(p.payment_id)]));
    const d = await deliv(p.order_id);
    const ob = await outbox(d.map((x) => x.id));
    const { count: att } = await sb.from("delivery_attempts").select("id", { count: "exact", head: true }).eq("order_id", p.order_id);
    return [d.length === 1 && ob.length === 1 && att === 1, { pedidos_de_envio: 8, itens_na_fila: ob.length, tentativas: att }];
  });
  // 8 — arquivo inexistente (+ formato inválido)
  await t(8, "Arquivo inexistente (e formato inválido)", async () => {
    const gone = await mkContent("PHOTO", "sumiu", `${ws}/teste-f7-nao-existe-${run}.png`, "image/png", 1500);
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [gone], 1500);
    await pay(p);
    const d = await deliv(p.order_id);
    const { data: cv } = await sb.from("conversations").select("attention").eq("lead_id", lead.id).single();
    const bad = await mkContent("VIDEO", "falso", await up("png", "image/png", bytes(PNG)), "image/png", 1500);
    const lead2 = await mkLead(EXT.bot);
    const p2 = await order(EXT.bot, lead2, [bad], 1500);
    await pay(p2);
    const d2 = await deliv(p2.order_id);
    return [d[0].state === "FAILED" && d[0].last_error === "arquivo_inexistente" && d[0].attempts === 1 && d[0].failure_kind === "permanent" && cv?.attention === true && d2[0].state === "FAILED" && d2[0].last_error === "formato_nao_suportado",
      { inexistente: `${d[0].state}:${d[0].last_error} (tentativas ${d[0].attempts})`, suporte_acionado: cv?.attention, video_que_e_png: `${d2[0].state}:${d2[0].last_error}` }];
  });
  // 9 + 16 — storage indisponível e recuperação
  await t(9, "Storage indisponível", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", p.order_id);
    await sb.from("payments").update({ financial_status: "APPROVED" }).eq("mp_payment_id", p.payment_id);
    const d0 = await deliv(p.order_id);
    testFaults.set(d0[0].id, "storage_down");
    await dispatchOrder(ws, p.order_id);
    const d = (await deliv(p.order_id))[0];
    const wait = Date.parse(d.next_attempt_at) - Date.now();
    (globalThis as any).__f9 = { order: p.order_id, id: d.id, lead };
    return [d.state === "RETRYING" && d.failure_kind === "transient" && d.last_error === "storage_indisponivel" && wait > 20_000 && (await outbox([d.id])).length === 0,
      { estado: d.state, motivo: d.last_error, proxima_tentativa_em_s: Math.round(wait / 1000) }];
  });
  await t(16, "Recuperação após falha", async () => {
    const f = (globalThis as any).__f9;
    testFaults.delete(f.id);
    await dispatchOrder(ws, f.order);                         // antes do prazo: não tenta (respeita o backoff)
    const early = (await deliv(f.order))[0].state;
    await due([f.id]);
    await sweepDeliveries(() => {});                          // a varredura do tick retoma
    const d = (await deliv(f.order))[0];
    const it = (await poll()).find((o) => o.payload?.deliveryId === f.id);
    await ext({ op: "ack", results: [{ id: it.id, ok: true, msgId: `true_${f.lead.chat_id}_R` }] });
    const fin = (await deliv(f.order))[0];
    return [early === "RETRYING" && d.state === "ACCEPTED" && d.attempts === 2 && fin.state === "SENT", { antes_do_prazo: early, depois: d.state, tentativas: d.attempts, final: fin.state }];
  });
  // 10 — Evolution indisponível (canal fora): backoff até o limite, depois FAILED + suporte, sem loop
  await t(10, "Evolution API indisponível", async () => {
    const lead = await mkLead(EVO.bot);
    const p = await order(EVO.bot, lead, [PHOTO], 1500);
    await pay(p);
    const states: string[] = [];
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) {
      const d = (await deliv(p.order_id))[0];
      states.push(`${d.state}#${d.attempts}`);
      if (d.state === "FAILED") break;
      await due([d.id]); await dispatchOrder(ws, p.order_id);
    }
    const d = (await deliv(p.order_id))[0];
    await due([d.id]); await dispatchOrder(ws, p.order_id);
    const after = (await deliv(p.order_id))[0];
    const { count: att } = await sb.from("delivery_attempts").select("id", { count: "exact", head: true }).eq("delivery_id", d.id);
    const { data: cv } = await sb.from("conversations").select("attention").eq("lead_id", lead.id).single();
    return [d.state === "FAILED" && d.attempts === MAX_ATTEMPTS && att === MAX_ATTEMPTS && after.attempts === MAX_ATTEMPTS && String(d.last_error).startsWith("canal_indisponivel") && cv?.attention === true,
      { sequencia: states, motivo: d.last_error, tentativas: att, depois_de_falhar: after.attempts, suporte: cv?.attention }];
  });
  // 11 — timeout: não reenvia no escuro
  await t(11, "Timeout durante envio", async () => {
    // (a) Evolution: sem resposta → UNKNOWN, sem novo envio automático
    const lead = await mkLead(EVO.bot);
    const p = await order(EVO.bot, lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", p.order_id);
    await sb.from("payments").update({ financial_status: "APPROVED" }).eq("mp_payment_id", p.payment_id);
    const d0 = await deliv(p.order_id); testFaults.set(d0[0].id, "timeout");
    await dispatchOrder(ws, p.order_id);
    const a = (await deliv(p.order_id))[0];
    await dispatchOrder(ws, p.order_id); await sweepDeliveries(() => {});
    const a2 = (await deliv(p.order_id))[0];
    const r = await retryDelivery(ws, lead.id, p.order_id, {});
    testFaults.delete(d0[0].id);
    // (b) extensão: pegou o arquivo e sumiu (sem confirmação) → investiga na conversa antes de reenviar
    const leadB = await mkLead(EXT.bot);
    const pb = await order(EXT.bot, leadB, [PHOTO2], 1500);
    await pay(pb);
    const db = (await deliv(pb.order_id))[0];
    const it = (await poll()).find((o) => o.payload?.deliveryId === db.id);   // extensão pegou ("enviando")…
    await sb.from("wa_outbox").update({ sent_at: new Date(Date.now() - 4 * 60_000).toISOString() }).eq("id", it.id); // …e não respondeu em 3 min
    const out1 = await poll();
    const ver = out1.find((o) => o.payload?.verify?.deliveryId === db.id);
    const mid = (await deliv(pb.order_id))[0].state;
    await ext({ op: "ack", results: [{ id: ver.id, ok: true, msgId: `true_${leadB.chat_id}_FOUND`, verified: true }] });
    const fin = (await deliv(pb.order_id))[0];
    const media = (await sb.from("wa_outbox").select("id").filter("payload->>deliveryId", "eq", db.id)).data || [];
    return [a.state === "UNKNOWN" && a2.state === "UNKNOWN" && a2.attempts === 1 && r.ok && r.actions[0].action === "verificando" && !!ver && ver.payload.verify.marker === it.payload.caption
      && mid === "UNKNOWN" && fin.state === "SENT" && fin.external_message_id === `wa:true_${leadB.chat_id}_FOUND` && media.length === 1,
      { evolution: `${a.state} → continua ${a2.state} (tentativas ${a2.attempts})`, pedido_de_reenvio: r.ok ? r.actions[0].action : r, extensao: { pediu_verificacao: !!ver, durante: mid, achou_na_conversa: fin.state, arquivos_na_fila: media.length } }];
  });
  // 12 — reenvio de conteúdo já enviado
  await t(12, "Reenvio de conteúdo já enviado", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    await pay(p);
    const d = (await deliv(p.order_id))[0];
    const it = (await poll()).find((o) => o.payload?.deliveryId === d.id);
    await ext({ op: "ack", results: [{ id: it.id, ok: true, msgId: `true_${lead.chat_id}_S` }] });
    const again = await dispatchOrder(ws, p.order_id, { expectedLeadId: lead.id, onlyContentIds: [PHOTO.raw] });
    const n0 = (await outbox([d.id])).length;
    const r1 = await retryDelivery(ws, lead.id, p.order_id, {});
    const r2 = await retryDelivery(ws, lead.id, p.order_id, { reportedMissing: true });
    await sb.from("deliveries").update({ sent_at: new Date(Date.now() - 5 * 60_000).toISOString() }).eq("id", d.id);
    const r3 = await retryDelivery(ws, lead.id, p.order_id, { reportedMissing: true });
    const n1 = (await outbox([d.id])).length;
    const it2 = (await poll()).find((o) => o.payload?.deliveryId === d.id);
    await ext({ op: "ack", results: [{ id: it2.id, ok: true, msgId: `true_${lead.chat_id}_S2` }] });
    await sb.from("deliveries").update({ sent_at: new Date(Date.now() - 5 * 60_000).toISOString() }).eq("id", d.id);
    const r4 = await retryDelivery(ws, lead.id, p.order_id, { reportedMissing: true });
    await ext({ op: "mack", ids: [`true_${lead.chat_id}_S2`], ack: 2 });
    const r5 = await retryDelivery(ws, lead.id, p.order_id, { reportedMissing: true });
    const n2 = (await outbox([d.id])).length;
    const acts = [r1, r2, r3, r4, r5].map((r: any) => r.actions?.[0]?.action);
    return [again.ok && n0 === 1 && acts.join(",") === "ja_enviado,aguarde,reenviando_a_pedido,reenvio_ja_feito,entrega_confirmada" && n1 === 2 && n2 === 2,
      { pedir_de_novo: `${n0} na fila (sem duplicar)`, acoes: acts, envios_totais: n2 }];
  });
  // 13 — pack com entrega parcial: retoma só o que faltou
  await t(13, "Pack com entrega parcialmente concluída", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PACK], 4000);
    await pay(p);
    const d = await deliv(p.order_id);
    const its = (await poll()).filter((o) => d.some((x) => x.id === o.payload?.deliveryId));
    const photoIt = its.find((o) => d.find((x) => x.id === o.payload.deliveryId)?.content_id === PHOTO.raw);
    const videoIt = its.find((o) => o !== photoIt);
    await ext({ op: "ack", results: [{ id: photoIt.id, ok: true, msgId: `true_${lead.chat_id}_PA` }, { id: videoIt.id, ok: false, error: "arquivo não baixado" }] });
    const mid = await deliv(p.order_id);
    const midState = await stateOf(p.order_id);
    await due(mid.filter((x) => x.state === "RETRYING").map((x) => x.id));
    await dispatchOrder(ws, p.order_id);
    const its2 = (await poll()).filter((o) => d.some((x) => x.id === o.payload?.deliveryId));
    await ext({ op: "ack", results: its2.map((o) => ({ id: o.id, ok: true, msgId: `true_${lead.chat_id}_PB` })) });
    const fin = await deliv(p.order_id);
    const photoSends = (await outbox([d.find((x) => x.content_id === PHOTO.raw)!.id])).length;
    return [mid.find((x) => x.content_id === PHOTO.raw)?.state === "SENT" && mid.find((x) => x.content_id === VIDEO.raw)?.state === "RETRYING" && midState === "DELIVERING"
      && its2.length === 1 && fin.every((x) => x.state === "SENT") && photoSends === 1,
      { meio: mid.map((x) => x.state), pedido_no_meio: midState, retomada_enviou: its2.length, final: fin.map((x) => x.state), foto_enviada_vezes: photoSends }];
  });
  // 14 — pedido de outra pessoa
  await t(14, "Cliente tentando acessar pedido de outra pessoa", async () => {
    const lead = await mkLead(EXT.bot), other = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    await pay(p);
    const a = await authorize(ws, p.order_id, other.id);
    const r = await retryDelivery(ws, other.id, p.order_id, { reportedMissing: true });
    const dsp = await dispatchOrder(ws, p.order_id, { expectedLeadId: other.id });
    const d = await deliv(p.order_id);
    return [!a.ok && (a as any).reason === "pedido_de_outro_cliente" && !r.ok && !dsp.ok && d.every((x) => x.state === "ACCEPTED"),
      { autorizacao: (a as any).reason, reenvio: (r as any).error, envio: dsp.reason }];
  });
  // 15 — arquivo que não pertence ao pedido
  await t(15, "Arquivo que não pertence ao pedido", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    await pay(p);
    const { data: forged } = await sb.from("deliveries").insert({ workspace_id: ws, order_id: p.order_id, lead_id: lead.id, content_id: VIDEO.raw, state: "QUEUED" }).select("id").single();
    await dispatchOrder(ws, p.order_id);
    const f = (await sb.from("deliveries").select("state,last_error").eq("id", forged!.id).single()).data!;
    const ob = await outbox([forged!.id]);
    const r = await retryDelivery(ws, lead.id, p.order_id, { contentId: PHOTO2.id });
    return [f.state === "FAILED" && f.last_error === "arquivo_fora_do_pedido" && ob.length === 0 && !r.ok && (r as any).error === "arquivo_fora_do_pedido",
      { linha_forjada: `${f.state}:${f.last_error}`, enviado: ob.length, pedir_outro_arquivo: (r as any).error }];
  });
  // 17 — reinicialização durante o processamento
  await t(17, "Reinicialização durante processamento", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PACK], 4000);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", p.order_id);
    await sb.from("payments").update({ financial_status: "APPROVED" }).eq("mp_payment_id", p.payment_id);
    const d = await deliv(p.order_id);
    const [a, b2] = d;
    // (a) caiu depois de reservar e ANTES de mandar para a fila
    await sb.from("deliveries").update({ state: "PROCESSING", attempts: 1, lease_until: new Date(Date.now() - 1000).toISOString() }).eq("id", a.id);
    // (b) caiu DEPOIS de colocar na fila e antes de marcar
    await sb.from("deliveries").update({ state: "PROCESSING", attempts: 1, lease_until: new Date(Date.now() - 1000).toISOString() }).eq("id", b2.id);
    const { data: ob } = await sb.from("wa_outbox").insert({ workspace_id: ws, bot_id: EXT.bot.id, chat_id: lead.chat_id, payload: { media: [{ url: "x", type: "foto" }], deliveryId: b2.id } }).select("id").single();
    const rec = await recoverExpired({ ws, orderId: p.order_id });
    const mid = await deliv(p.order_id);
    await dispatchOrder(ws, p.order_id);
    const fin = await deliv(p.order_id);
    const na = (await outbox([a.id])).length, nb = (await outbox([b2.id])).length;
    return [rec === 2 && mid.find((x) => x.id === a.id)?.state === "RETRYING" && mid.find((x) => x.id === b2.id)?.state === "ACCEPTED" && fin.every((x) => x.state === "ACCEPTED") && na === 1 && nb === 1 && fin.find((x) => x.id === b2.id)?.outbox_id === ob!.id,
      { recuperados: rec, caiu_antes_da_fila: `${mid.find((x) => x.id === a.id)?.state} → reenviado 1 vez (${na})`, caiu_depois_da_fila: `${mid.find((x) => x.id === b2.id)?.state} sem reenviar (${nb})` }];
  });
  // 18 — valor divergente
  await t(18, "Pedido com pagamento de valor divergente", async () => {
    const lead = await mkLead(EXT.bot);
    const p = await order(EXT.bot, lead, [PHOTO], 1500);
    await pay(p, 10);
    const d = await deliv(p.order_id);
    const r = await dispatchOrder(ws, p.order_id, { expectedLeadId: lead.id });
    // e se alguém marcar o pedido como pago na mão com o pagamento em erro: continua bloqueado
    await sb.from("orders").update({ origin: "painel", status: "pago" }).eq("workspace_id", ws).eq("id", p.order_id);
    const marked = (await sb.from("orders").select("status").eq("id", p.order_id).single()).data?.status;
    const r2 = await dispatchOrder(ws, p.order_id, { expectedLeadId: lead.id });
    const d2 = await deliv(p.order_id);
    const ob = await outbox(d2.map((x) => x.id));
    return [d.length === 0 && !r.ok && r.reason === "valor_divergente" && marked === "pago" && !r2.ok && r2.reason === "valor_divergente" && ob.length === 0,
      { entregas: d.length, envio: r.reason, pedido_marcado_pago_na_mao: `${marked} → ${r2.reason}`, na_fila: ob.length }];
  });

  R.sort((a, b) => a.n - b.n);
  return json({ run, passed: R.filter((r) => r.pass).length, total: R.length, results: R });
};

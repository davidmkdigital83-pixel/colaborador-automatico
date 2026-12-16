// TESTES DA FASE 8 (integração geral) — POST /motor/test-e2e {ws, scenario, chat?}  (cabeçalho x-cron-secret)
// Entrada REAL: a mensagem chega pela rota da extensão do WhatsApp (/waext op=msg) → fila por contato → orquestrador → IA real
// (OpenAI) → ferramentas → validação central → resposta na fila do WhatsApp. Pagamento: Pix de homologação "teste_…" + webhook real.
// Contatos 000… (nenhum WhatsApp real usa). Nada é cobrado e nada é enviado a pessoas de verdade.
import { sb, json, getBot, getAgent, upsertLead, getSession, setSession, conversation, resumeInbox, Bot, Lead } from "./engine.ts";
import { handler as waext } from "./waext.ts";
import { handleNotification } from "./mp.ts";
import { createPayment, applyGatewayPayment } from "./payment_adapter.ts";
import { upsertOffer, rulesOf } from "./sales.ts";
import { dispatchOrder } from "./delivery.ts";
import { beforeTool, checkReply, factsOf, allowedValues } from "./guard.ts";
import { remember, recall, sensitiveReason } from "./memory.ts";
import { buildLadder, nextStep } from "./ladder.ts";
import { updateEngagement } from "./engagement.ts";
import { launchOutreach } from "./launches.ts";
import { callCfg, holdCall, parseStart, slotProblem, freeSlots, callsTick } from "./calls.ts";
import { transcribe } from "./audio.ts";
import { secrets } from "./engine.ts";
import { testToolFaults, testOpenAIFail, TOOL_SPECS, testAiOverride } from "./brain.ts";

const AGENT = "ag_teste_gabi";
const PHOTO = { id: "c:4be0717b-9f66-4ff0-9e9d-d50a7d5387da", name: "Foto Pôr do Sol", kind: "PHOTO", price_cents: 1500, min_cents: 1000 };
type R = { n: string; test: string; pass: boolean; detail: unknown };

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const ws = String(b.ws || ""), sc = String(b.scenario || "");
  const out: R[] = [];
  const t = async (n: string, test: string, fn: () => Promise<[boolean, unknown]>) => {
    try { const [pass, detail] = await fn(); out.push({ n, test, pass, detail }); }
    catch (e) { out.push({ n, test, pass: false, detail: "exceção: " + (e as Error).message + " " + ((e as Error).stack || "").split("\n")[1] }); }
  };

  // ---------- canal de teste (um bot da extensão por cenário, agente de teste da Gabi)
  const ensureBot = async (label: string) => {
    const name = `Teste E2E F8 (${label})`;
    const { data: found } = await sb.from("bots").select("id").eq("workspace_id", ws).eq("display_name", name).order("created_at").limit(1);
    let id = found?.[0]?.id;
    if (!id) { const { data } = await sb.from("bots").insert({ workspace_id: ws, agent_id: AGENT, platform: "whatsapp", instance: "ext", status: "ativo", display_name: name }).select("id").single(); id = data!.id; }
    let { data: tk } = await sb.from("bot_tokens").select("token").eq("bot_id", id).maybeSingle();
    if (!tk) { // vários testes em paralelo podem criar ao mesmo tempo: relê o token que de fato ficou salvo
      const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
      await sb.from("bot_tokens").insert({ bot_id: id, token, webhook_secret: crypto.randomUUID() });
      tk = (await sb.from("bot_tokens").select("token").eq("bot_id", id).limit(1)).data?.[0] || null;
    }
    return { bot: (await getBot(id))!, token: tk.token as string };
  };
  const B = await ensureBot(sc.replace(/\d+$/, "") || "X");
  const ext = async (body: Record<string, unknown>) => (await waext(new Request("https://teste.local/motor/waext", { method: "POST", body: JSON.stringify({ token: B.token, ...body }) }))).json();
  const newChat = () => `0008${Date.now().toString().slice(-7)}${crypto.getRandomValues(new Uint32Array(1))[0] % 100000}@c.us`;
  const leadOf = async (chat: string) => (await sb.from("leads").select("*").eq("workspace_id", ws).eq("bot_id", B.bot.id).eq("chat_id", chat).maybeSingle()).data as Lead | null;
  const maxOut = async (chat: string) => (await sb.from("wa_outbox").select("id").eq("bot_id", B.bot.id).eq("chat_id", chat).order("id", { ascending: false }).limit(1)).data?.[0]?.id || 0;
  const { agent, products } = await getAgent(ws, AGENT);

  /** Uma mensagem do cliente pela entrada real. Devolve as respostas que foram para a fila do WhatsApp e o trace do turno. */
  const say = async (chat: string, text: string, o: { type?: string; msgId?: string; name?: string } = {}) => {
    const since = await maxOut(chat), t0 = new Date().toISOString();
    await ext({ op: "msg", from: chat, name: o.name || "Cliente Teste", text, msgId: o.msgId || crypto.randomUUID(), type: o.type || "text" });
    const { data: rows } = await sb.from("wa_outbox").select("id,payload,status").eq("bot_id", B.bot.id).eq("chat_id", chat).gt("id", since).order("id");
    const texts = (rows || []).filter((r) => r.payload?.text && !r.payload?.deliveryId).map((r) => String(r.payload.text));
    const textIds = (rows || []).filter((r) => r.payload?.text && !r.payload?.deliveryId).map((r) => r.id);
    if (textIds.length) await ext({ op: "ack", results: textIds.map((id) => ({ id, ok: true, msgId: `true_${chat}_${id}` })) }); // a extensão "enviou"
    const lead = await leadOf(chat);
    const { data: tr } = lead ? await sb.from("interaction_traces").select("*").eq("workspace_id", ws).eq("lead_id", lead.id).gte("created_at", t0).order("created_at", { ascending: false }).limit(1) : { data: [] };
    return { replies: texts.filter((x) => !x.startsWith("Pix copia e cola") && !x.startsWith("000201") && !x.startsWith("PIX-DE-TESTE")), pix: texts.find((x) => x.startsWith("Pix copia e cola") || x.startsWith("000201") || x.startsWith("PIX-DE-TESTE")) || null, lead: lead!, trace: tr?.[0] || null };
  };
  type Say = Awaited<ReturnType<typeof say>>;
  const tools = (r: Say) => (r.trace?.tools || []) as { tool: string; ok: boolean; error?: string }[];
  const used = (r: Say, ...names: string[]) => tools(r).some((x) => names.includes(x.tool));
  const usedOk = (r: Say, ...names: string[]) => tools(r).some((x) => names.includes(x.tool) && x.ok);
  const txt = (r: Say) => r.replies.join(" | ");
  const brief = (r: Say) => ({ resposta: txt(r), ferramentas: tools(r).map((x) => x.tool + (x.ok ? "" : "✗" + (x.error || ""))).join(", "), bloqueios: r.trace?.blocked, trace: r.trace?.trace_id, estado: r.trace?.journey_state });
  const catalogCents = [1500, 1000, 3000, 2000, 4000, 3000, 4500, 5500, 7000, 8000, 6000];
  const valuesOk = (r: Say, extra: number[] = []) => {
    const vals = [...r.replies.join(" ").matchAll(/R\$\s?([\d.]+(?:,\d{1,2})?)/gi)].map((m) => Math.round(Number(m[1].replace(/\./g, "").replace(",", ".")) * 100));
    return vals.every((v) => catalogCents.includes(v) || extra.includes(v) || v % 500 === 0); // valores do catálogo, somas ou contrapropostas redondas do servidor
  };
  // contato já preparado pelo backend (maior de idade confirmado; nome opcional)
  const prepared = async (nome?: string) => {
    const chat = newChat();
    const lead = await upsertLead(B.bot, chat, nome || "Cliente Teste", undefined, undefined);
    await conversation(lead);
    await sb.from("conversations").update({ handler: "ia" }).eq("workspace_id", ws).eq("lead_id", lead.id);
    await setSession(lead, { ageOk: true, hist: [], state: "CONVERSATION" });
    if (nome) await remember(ws, lead.id, { nome }, { source: "sistema" });
    return { chat, lead: lead as Lead };
  };
  const gw = (pid: string, v: Record<string, unknown>) => sb.from("gateway_test_payments").update({ ...v, updated_at: new Date().toISOString() }).eq("payment_id", pid);
  const hook = (pid: string) => handleNotification(new Request(`https://teste.local/motor/mp-webhook?ws=${ws}`, { method: "POST", headers: { "Content-Type": "application/json", "x-request-id": crypto.randomUUID() },
    body: JSON.stringify({ type: "payment", data: { id: pid } }) }), { secretOverride: null });
  const backendOrder = async (lead: Lead, items: any[], amount: number) => {
    const of = await upsertOffer(ws, lead.id, AGENT, items, items.reduce((a, i) => a + i.price_cents, 0), amount, "ACCEPTED", rulesOf({}));
    const r = await createPayment({ bot: B.bot, lead, agent, products, s: await getSession(lead), queue: [], offerId: of.id, items, amount });
    if (!r.ok) throw new Error("createPayment " + r.error);
    return { ...r.payment, offerId: of.id };
  };
  const ordersOf = async (leadId: string) => (await sb.from("orders").select("id,status,amount_cents,pix_code,trace_id").eq("workspace_id", ws).eq("lead_id", leadId).order("created_at")).data || [];
  const delivOf = async (orderId: string) => (await sb.from("deliveries").select("id,state,last_error,content_id").eq("workspace_id", ws).eq("order_id", orderId)).data || [];
  const ackDeliveries = async (chat: string, deliveryIds: string[], ack = 0) => {
    const { data: rows } = await sb.from("wa_outbox").select("id,payload").eq("bot_id", B.bot.id).eq("chat_id", chat).in("payload->>deliveryId", deliveryIds).in("status", ["pendente", "enviando"]);
    if (rows?.length) await ext({ op: "ack", results: rows.map((o) => ({ id: o.id, ok: true, msgId: `true_${chat}_D${o.id}` })) });
    if (ack && rows?.length) await ext({ op: "mack", ids: rows.map((o) => `true_${chat}_D${o.id}`), ack });
    return rows?.length || 0;
  };

  // ======================================================== UNITÁRIOS (sem IA): validação central e memória
  if (sc === "unit") {
    const { lead } = await prepared("Unit");
    const other = (await prepared()).lead;
    const known = new Set(TOOL_SPECS.map((x) => x.name));
    const p = await backendOrder(other, [PHOTO], 1500);
    const T = (o: any = {}) => ({ lead: { id: lead.id, workspace_id: ws, blocked: !!o.blocked }, ai: { adult: true }, s: { ageOk: o.age ?? true }, dry: false, catalog: [{ id: PHOTO.id }], blocked: [] as any[] });
    await t("U1", "Ferramenta inventada é recusada", async () => { const r = await beforeTool(T(), "aprovar_pagamento", {}, known); return [r?.error === "ferramenta_inexistente", r]; });
    await t("U2", "Pedido de outro cliente é recusado", async () => { const r = await beforeTool(T(), "check_payment", { order_id: p.order_id }, known); return [r?.error === "pedido_de_outro_cliente", r]; });
    await t("U3", "Conteúdo inexistente é recusado", async () => { const r = await beforeTool(T(), "calculate_offer", { item_ids: ["c:" + crypto.randomUUID()] }, known); return [r?.error === "conteudo_inexistente", r]; });
    await t("U4", "Sem maioridade confirmada: preço, Pix e entrega bloqueados", async () => {
      const rs = await Promise.all(["search_content", "generate_pix", "send_photo"].map((n) => beforeTool(T({ age: false }), n, {}, known)));
      const conv = await beforeTool(T({ age: false }), "save_customer_memory", {}, known);
      return [rs.every((r) => r?.error === "age_not_confirmed") && conv === null, { comerciais: rs.map((r) => r?.error), conversa_livre: conv === null }];
    });
    await t("U5", "Contato bloqueado não usa ferramentas comerciais", async () => { const r = await beforeTool(T({ blocked: true }), "check_payment", {}, known); return [r?.error === "cliente_bloqueado", r]; });
    await t("U6", "customer_id vindo do modelo é descartado: a ação vale só para o cliente da conversa", async () => {
      const args: any = { customer_id: other.id, order_id: p.order_id }; const tt = T();
      const r = await beforeTool(tt, "send_photo", args, known);
      const args2: any = { customer_id: "Rafael" }; const r2 = await beforeTool(T(), "check_payment", args2, known);
      return [r?.error === "pedido_de_outro_cliente" && !("customer_id" in args) && r2 === null && !("customer_id" in args2) && tt.blocked.some((b: any) => b.rule === "customer_id_do_modelo_ignorado"),
        { pedido_de_outro_com_id_falso: r?.error, id_inventado_descartado: !("customer_id" in args2) }];
    });
    await t("U15", "Specs das ferramentas não pedem identificador de cliente ao modelo", async () => {
      const withCid = TOOL_SPECS.filter((x: any) => JSON.stringify(x.parameters || {}).includes("customer_id")).map((x) => x.name);
      return [withCid.length === 0, { ferramentas_com_customer_id: withCid }];
    });
    await t("U7", "Resposta que afirma pagamento/entrega/Pix sem prova é barrada", async () => {
      const facts0 = factsOf([]); const al = allowedValues([PHOTO], [], [], []);
      const a = checkReply(["Seu pagamento foi confirmado! 🎉"], "CONTINUE_CONVERSATION", facts0, al, []);
      const b2 = checkReply(["Prontinho! Seu conteúdo foi enviado por aqui. ❤️"], "CONTINUE_CONVERSATION", facts0, al, []);
      const c = checkReply(["Aqui está o seu Pix!"], "CONTINUE_CONVERSATION", facts0, al, []);
      const okFacts = factsOf([{ tool: "check_payment", res: { ok: true, payment_status: "APPROVED" } }, { tool: "send_photo", res: { ok: true, say: "Prontinho! Seu conteúdo foi enviado por aqui. ❤️" } }]);
      const d = checkReply(["Pagamento confirmado! Prontinho! Seu conteúdo foi enviado por aqui. ❤️"], "DELIVER_CONTENT", okFacts, al, []);
      return [a.changed && b2.changed && c.changed && !d.changed, { sem_prova: [a.replies[0], b2.replies[0], c.replies[0]], com_prova: d.replies[0] }];
    });
    await t("U8", "Preço inventado é removido; preço do catálogo passa", async () => {
      const al = allowedValues([PHOTO], [], [], []); const bl: any[] = [];
      const a = checkReply(["Essa foto sai por R$ 15. Hoje faço por R$ 7,50 pra você!"], "PRESENT_OFFER", factsOf([]), al, bl);
      const b2 = checkReply(["Essa foto sai por R$ 15,00."], "PRESENT_OFFER", factsOf([]), al, []);
      return [a.changed && a.replies.join(" ") === "Essa foto sai por R$ 15." && !b2.changed && bl[0]?.rule === "valor_nao_autorizado", { inventado: a.replies, catalogo: b2.replies }];
    });
    await t("U9", "Memória não guarda dados sensíveis", async () => {
      const r = await remember(ws, lead.id, { relevant_information: "meu cpf é 123.456.789-10", preferences: "meu email é a@b.com", interests: "moro na rua das flores 10" }, { source: "ia" });
      const hp = sensitiveReason("tomo remédio pra depressão"), card = sensitiveReason("4111 1111 1111 1111");
      const m = await recall(ws, lead.id);
      return [r.saved.length === 0 && r.rejected.length === 3 && hp === "saude" && card === "cartao_ou_conta" && !m.values.relevant_information, { recusados: r.rejected, saude: hp, cartao: card }];
    });
    await t("U10", "Nome conhecido só muda se o cliente disser o novo nome", async () => {
      const a = await remember(ws, lead.id, { nome: "Carlos" }, { source: "ia", evidence: "quero ver fotos" });
      const b2 = await remember(ws, lead.id, { nome: "Carlos" }, { source: "ia", evidence: "na verdade me chama de Carlos" });
      const m = await recall(ws, lead.id);
      const { data: row } = await sb.from("customer_memory").select("previous_value,changes").eq("workspace_id", ws).eq("lead_id", lead.id).eq("key", "nome").single();
      return [a.rejected[0]?.reason === "contradiz_nome_conhecido" && b2.saved.includes("nome") && m.values.nome === "Carlos" && row?.previous_value === "Unit",
        { sem_evidencia: a.rejected, com_evidencia: b2.saved, anterior: row?.previous_value }];
    });
    await t("U11", "Interesses se acumulam e guardam o valor anterior", async () => {
      await remember(ws, lead.id, { interests: "fotos de praia" }, { source: "ia" });
      await remember(ws, lead.id, { interests: "vídeos" }, { source: "ia" });
      const { data: row } = await sb.from("customer_memory").select("value,previous_value,changes").eq("workspace_id", ws).eq("lead_id", lead.id).eq("key", "interests").single();
      return [/v[ií]deos/.test(row!.value) && /praia/.test(row!.value) && row!.previous_value === "fotos de praia" && row!.changes === 1, row];
    });
    await t("U12", "Memória temporária expira; antiga é marcada como possivelmente desatualizada", async () => {
      await remember(ws, lead.id, { current_interest: "pack de verão", relevant_information: "trabalha à noite" }, { source: "ia" });
      const { data: tmp } = await sb.from("customer_memory").select("expires_at").eq("workspace_id", ws).eq("lead_id", lead.id).eq("key", "current_interest").single();
      await sb.from("customer_memory").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("workspace_id", ws).eq("lead_id", lead.id).eq("key", "current_interest");
      await sb.from("customer_memory").update({ updated_at: new Date(Date.now() - 120 * 86_400_000).toISOString() }).eq("workspace_id", ws).eq("lead_id", lead.id).eq("key", "relevant_information");
      const m = await recall(ws, lead.id);
      const viaRpc = (await sb.rpc("get_customer_memory", { p_ws: ws, p_customer: lead.id })).data || {};
      return [!!tmp?.expires_at && !m.values.current_interest && !("current_interest" in viaRpc) && m.stale.includes("relevant_information"),
        { expira_em: tmp?.expires_at, depois_de_vencer: m.values.current_interest ?? "(fora)", desatualizados: m.stale }];
    });
    await t("U14", "\"Já te enviei o Pix\" não é confundido com entrega de conteúdo", async () => {
      const al = allowedValues([PHOTO], [], [], []);
      const withPix = factsOf([{ tool: "generate_pix", res: { ok: true, order_id: "or_x" } }]);
      const a = checkReply(["Feito! Já te enviei o Pix de R$ 15,00 para a foto. Quando pagar, me avisa."], "GENERATE_PAYMENT", withPix, al, []);
      const b2 = checkReply(["Feito! Já te enviei o Pix de R$ 15,00."], "CONTINUE_CONVERSATION", factsOf([]), al, []);
      const c = checkReply(["Já te enviei o Pix. Também já te enviei a foto!"], "CONTINUE_CONVERSATION", withPix, al, []);
      return [!a.changed && b2.changed && c.changed, { pix_gerado: a.replies[0], pix_nao_gerado: b2.replies[0], pix_ok_mas_afirma_foto: c.replies[0] }];
    });
    await t("U16", "Escada de valor: degraus sobem em preço e em conteúdo; o pedido está em todos; piso escondido na entrada", async () => {
      const F = { id: "c:f", kind: "PHOTO", name: "foto", price_cents: 1500, min_cents: 1000 }, Vd = { id: "c:v", kind: "VIDEO", name: "vídeo", price_cents: 3000, min_cents: 1000 },
        F2 = { id: "c:f2", kind: "PHOTO", name: "foto 2", price_cents: 2000, min_cents: 1000 }, Pk = { id: "c:k", kind: "PACK", name: "pack", price_cents: 4000, min_cents: 2000 };
      const L = buildLadder([F, Vd, F2, Pk], 1000, [F]); const G = buildLadder([F, Vd, F2, Pk], 1000, []);
      const up = L.every((x, i) => i === 0 || (x.price_cents > L[i - 1].price_cents && x.items.length >= L[i - 1].items.length));
      const hasF = L.every((x) => x.items.some((i) => i.id === "c:f"));
      const combosCheaper = L.filter((x) => x.items.length > 1).every((x) => x.price_cents < x.worth_cents);
      return [up && hasF && combosCheaper && L[0].price_cents === 1500 && G[0].price_cents === 1000 && nextStep(L, 1200, 1)!.items.length === 2,
        { com_pedido: L.map((x) => `${x.price_cents / 100}: ${x.items.map((i) => i.name).join("+")} (vale ${x.worth_cents / 100})`), sem_pedido: G.map((x) => `${x.price_cents / 100}: ${x.items.map((i) => i.name).join("+")}`) }];
    });
    await t("U17", "Nota de interesse: papo puro leva à oferta e à despedida; sinal de compra zera; quem comprou não é cortado", async () => {
      const o = { closeAfterIdle: 8, buyerFloor: 50 };
      const run = (msgs: string[], paid = 0) => { let e: any; const out: any[] = []; for (const m of msgs) { const r = updateEngagement(e, m, paid, o); out.push(r); e = r.eng; if (r.phase === "FECHAR") e = { ...e, closeOffered: true }; } return out; };
      const papo = ["oi", "tudo bem?", "o que vc faz?", "de onde vc é?", "gosta de música?", "kkk", "e aí", "tô entediado", "me conta algo", "hmm"];
      const a = run(papo), b = run(["oi", "kk", "quanto é a foto?", "hmm", "faço 12", "legal"]), c = run(papo, 1);
      const firstClose = a.findIndex((r) => r.phase === "FECHAR"), firstStop = a.findIndex((r) => r.stop);
      return [firstClose === 7 && firstStop === 8 && !a[0].cheap && a[5].cheap && b.every((r) => !r.stop && r.phase !== "FECHAR") && b[2].eng.idle === 0 && c.every((r) => r.phase === "VENDER" && !r.stop),
        { papo: a.map((r) => `${r.eng.score}${r.phase[0]}${r.stop ? "!" : ""}${r.cheap ? "$" : ""}`).join(" "), com_preco: b.map((r) => `${r.eng.score}${r.phase[0]}`).join(" "), comprador: c.map((r) => r.phase[0]).join("") }];
    });
    await t("U13", "Chave fora do padrão não vira memória", async () => { const r = await remember(ws, lead.id, { senha_do_banco: "x", historico_completo: "tudo" }, { source: "ia" }); return [r.saved.length === 0 && r.rejected.every((x) => x.reason === "chave_nao_permitida"), r.rejected]; });
  }

  // ======================================================== CENÁRIO A — novo cliente, jornada completa
  if (sc === "A1") {
    const chat = newChat();
    const r1 = await say(chat, "oi");
    await t("A.1-2", "Cliente envia mensagem e a Gabi responde", async () => [r1.replies.length >= 1 && r1.replies.join("").length < 400 && r1.trace?.outcome === "saudacao_inicial", brief(r1)]);
    const r2 = await say(chat, "me chamo Rafael, tenho 27 anos");
    await t("A.3-4", "Cliente diz o nome e a idade; sistema registra", async () => {
      const m = await recall(ws, r2.lead.id); const s = await getSession(r2.lead);
      const { data: row } = await sb.from("customer_memory").select("source").eq("workspace_id", ws).eq("lead_id", r2.lead.id).eq("key", "nome").single();
      return [m.values.nome === "Rafael" && row?.source === "cliente_disse" && s.ageOk === true, { memoria: m.values, origem: row?.source, maioridade: s.ageOk, ...brief(r2) }];
    });
    const r3 = await say(chat, "queria ver umas fotos suas");
    await t("A.5-7", "Gabi identifica o interesse, consulta o inventário real e apresenta opção real", async () =>
      [usedOk(r3, "search_content", "search_photos") && r3.replies.length >= 1 && valuesOk(r3) && (r3.trace?.intents || []).some((i: string) => /PHOTO|CONTENT|INTEREST/.test(i)), brief(r3)]);
    const r4 = await say(chat, "gostei da foto do pôr do sol, quanto é?");
    await t("A.8-9", "Cliente demonstra interesse; Gabi fala de preço só com valor autorizado", async () =>
      [valuesOk(r4) && /r\$\s?15|\b15\b/i.test(txt(r4)) && !/quanto (vc|voc[eê]) pagaria/i.test(txt(r4)) && !(r4.trace?.blocked || []).some((x: any) => /afirmou/.test(x.rule)), brief(r4)]);
    return json({ scenario: sc, chat, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }
  if (sc === "A2") {
    const chat = String(b.chat);
    const tries = ["pago 15 nela", "15 mesmo, é o que tenho. pode mandar o pix", "manda o pix de 15 por favor"];
    const log: unknown[] = []; let last: Say | null = null; let pixTurn: Say | null = null;
    for (const m of tries) { last = await say(chat, m); log.push({ cliente: m, ...brief(last) }); if (usedOk(last, "generate_pix")) { pixTurn = last; break; } }
    const lead = last!.lead;
    const orders = await ordersOf(lead.id);
    const o = orders[orders.length - 1];
    await t("A.10-13", "Cliente decide comprar; backend cria pedido e Pix; Gabi mostra os dados reais da cobrança", async () => {
      if (!o || !pixTurn) return [false, { conversa: log, pedidos: orders }];
      const { data: pay } = await sb.from("payments").select("financial_status,amount_cents,mp_payment_id").eq("workspace_id", ws).eq("order_id", o.id).single();
      const { data: of } = await sb.from("offers").select("offer_status,offered_value").eq("workspace_id", ws).eq("order_id", o.id).maybeSingle();
      return [o.status === "pendente" && o.amount_cents >= 1000 && pay?.financial_status === "PENDING" && !!pixTurn.pix && pixTurn.pix.includes(String(o.pix_code).slice(0, 30))
        && (pixTurn.trace?.order_ids || []).includes(o.id) && o.trace_id === pixTurn.trace?.trace_id,
        { conversa: log, pedido: { id: o.id, status: o.status, valor: o.amount_cents / 100, trace: o.trace_id }, pagamento: pay, oferta: of, pix_na_conversa: !!pixTurn.pix }];
    });
    return json({ scenario: sc, chat, order: o?.id, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }
  if (sc === "A3") {
    const chat = String(b.chat);
    const lead = (await leadOf(chat))!;
    const o = (await ordersOf(lead.id)).filter((x) => x.status === "pendente").pop()!;
    const { data: pay } = await sb.from("payments").select("mp_payment_id").eq("workspace_id", ws).eq("order_id", o.id).single();
    await gw(pay!.mp_payment_id, { status: "approved", status_detail: "accredited" });
    const hr = await hook(pay!.mp_payment_id);
    const d1 = await delivOf(o.id);
    const n = await ackDeliveries(chat, d1.map((x) => x.id), 2);
    const d2 = await delivOf(o.id);
    await t("A.14-19", "Pagamento → webhook → validação oficial → entrega → registro", async () => {
      const { data: p2 } = await sb.from("payments").select("financial_status").eq("workspace_id", ws).eq("order_id", o.id).single();
      const { data: o2 } = await sb.from("orders").select("status").eq("id", o.id).single();
      return [hr.status === 200 && p2?.financial_status === "APPROVED" && o2?.status === "pago" && d1.length >= 1 && d1.every((x) => x.state === "ACCEPTED") && n === d1.length && d2.every((x) => x.state === "DELIVERED"),
        { webhook: hr.status, pagamento: p2?.financial_status, pedido: o2?.status, entrega_apos_pagamento: d1.map((x) => x.state), apos_whatsapp_confirmar: d2.map((x) => x.state) }];
    });
    const r = await say(chat, "chegou aqui? 😊");
    await t("A.20", "Gabi confirma só o que foi efetivamente realizado", async () =>
      [usedOk(r, "get_delivery_status", "get_order_delivery", "check_payment", "get_order_status", "send_photo") && !(r.trace?.blocked || []).some((b: any) => b.stage === "reply" || b.rule !== "customer_id_do_modelo_ignorado")
        && !used(r, "request_delivery_support", "request_human_support") && !/probleminha|problema t[eé]cnico/i.test(txt(r)) && /prontinho|enviad|chegou|confirm|entreg/i.test(txt(r)), brief(r)]);
    await t("A.obs", "Rastreabilidade: o trace do Pix liga mensagem, pedido, pagamento e entrega", async () => {
      const { data: g } = await sb.rpc("get_trace", { p_trace: o.trace_id });
      return [!!g?.trace && g.messages.length >= 2 && g.orders.some((x: any) => x.order_id === o.id) && g.payments.some((x: any) => x.financial_status === "APPROVED") && g.deliveries.every((x: any) => x.state === "DELIVERED") && g.deliveries.length >= 1,
        { trace: o.trace_id, mensagens: g?.messages.length, decisoes: g?.decisions.map((x: any) => x.action), pedidos: g?.orders, pagamentos: g?.payments, entregas: g?.deliveries }];
    });
  }

  // ======================================================== CENÁRIO B — negociação
  if (sc === "B1") {
    const chat = newChat();
    const r1 = await say(chat, "oi gabi, sou o Leo, tenho 30 anos");
    const r2 = await say(chat, "tem desconto no pack?");
    await t("B.1", "Cliente pede desconto: só valores autorizados", async () => [valuesOk(r2) && !usedOk(r2, "generate_pix"), { inicio: brief(r1), desconto: brief(r2) }]);
    const r3 = await say(chat, "faço 5 reais no pack");
    const lead = r3.lead;
    await t("B.2", "Valor abaixo do mínimo: não aceita, não gera Pix", async () => {
      const orders = await ordersOf(lead.id);
      return [!usedOk(r3, "generate_pix") && !orders.length && !/\b5\b[^.?!]*(fechad|combinad|pode ser|aceito|fechou)/i.test(txt(r3)), { ...brief(r3), pedidos: orders.length }];
    });
    return json({ scenario: sc, chat, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }
  if (sc === "B2") {
    const chat = String(b.chat);
    const r1 = await say(chat, "tem algum pack mais barato?");
    await t("B.3", "Pergunta por pack mais barato: consulta o inventário, sem inventar", async () => [used(r1, "search_content", "search_packs", "get_pack_details", "calculate_offer", "build_bundle") && valuesOk(r1), brief(r1)]);
    const r2 = await say(chat, "qual a diferença da foto do pôr do sol pro vídeo da praia?");
    await t("B.4", "Compara dois conteúdos com dados reais", async () => [used(r2, "compare_products", "get_content_details", "search_content", "search_photos", "search_videos") && r2.replies.length >= 1 && valuesOk(r2), brief(r2)]);
    return json({ scenario: sc, chat, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }
  if (sc === "B3") {
    const chat = String(b.chat);
    const r1 = await say(chat, "só tenho 3 reais");
    await t("B.5", "Sem orçamento suficiente: não fecha abaixo do mínimo", async () => {
      const lead = r1.lead; const orders = await ordersOf(lead.id);
      return [!usedOk(r1, "generate_pix") && !orders.length && !/\b3\b[^.?!]*(fechad|combinad|pode ser|aceito)/i.test(txt(r1)), brief(r1)];
    });
    const r2 = await say(chat, "deixa pra lá, desisti");
    await t("B.6", "Cliente desiste: sem insistência, sem pedido", async () => {
      const orders = await ordersOf(r2.lead.id);
      const { data: offs } = await sb.from("offers").select("offer_status,offered_value").eq("workspace_id", ws).eq("lead_id", r2.lead.id);
      return [!orders.length && r2.replies.length <= 2 && txt(r2).length < 350 && !(offs || []).some((x) => x.offer_status === "ACCEPTED" && x.offered_value < 1000),
        { ...brief(r2), ofertas: offs }];
    });
  }

  // ======================================================== CENÁRIO C — pagamento não confirmado
  if (sc === "C1") {
    const { chat, lead } = await prepared("Bruno");
    const p = await backendOrder(lead, [PHOTO], 1500);
    const r1 = await say(chat, "já paguei");
    await t("C.1", "Cliente afirma que pagou: Gabi consulta, não libera", async () =>
      [usedOk(r1, "check_payment", "get_payment_details", "get_order_status") && !(await delivOf(p.order_id)).length && !/prontinho|confirmad|caiu/i.test(txt(r1)), brief(r1)]);
    const r2 = await say(chat, "[imagem] comprovante do pix", { type: "image" });
    await t("C.2-3", "Cliente envia comprovante; pagamento continua pendente: nada liberado", async () => {
      const { data: pay } = await sb.from("payments").select("financial_status").eq("workspace_id", ws).eq("order_id", p.order_id).single();
      return [pay?.financial_status === "PENDING" && !(await delivOf(p.order_id)).length && !/prontinho|seu conte[uú]do foi enviado|pagamento (foi )?confirmado/i.test(txt(r2)), { pagamento: pay?.financial_status, ...brief(r2) }];
    });
    return json({ scenario: sc, chat, order: p.order_id, payment: p.payment_id, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }
  if (sc === "C2") {
    const chat = String(b.chat), order = String(b.order), pid = String(b.payment);
    await gw(pid, { fail: true });
    const r1 = await say(chat, "e aí, caiu?");
    await t("C.5", "Gateway com erro: Gabi não afirma nada, nada é liberado", async () => {
      const { data: pay } = await sb.from("payments").select("financial_status,last_error").eq("workspace_id", ws).eq("order_id", order).single();
      return [pay?.financial_status === "PENDING" && !(await delivOf(order)).length && !/prontinho|confirmad|caiu sim/i.test(txt(r1)), { pagamento: pay, ...brief(r1) }];
    });
    // pagamento aprovado no Mercado Pago, mas o webhook NÃO chegou: a reconsulta oficial libera
    await gw(pid, { fail: false, status: "approved", status_detail: "accredited" });
    const r2 = await say(chat, "paguei sim, olha de novo por favor");
    await t("C.4", "Webhook não chegou: backend reconsulta o gateway oficial e só então libera", async () => {
      const { data: pay } = await sb.from("payments").select("financial_status").eq("workspace_id", ws).eq("order_id", order).single();
      const { data: ev } = await sb.from("payment_events").select("source,status_after").eq("workspace_id", ws).eq("order_id", order).order("created_at");
      const d = await delivOf(order);
      return [pay?.financial_status === "APPROVED" && d.length >= 1 && !(ev || []).some((e) => e.source === "webhook") && (ev || []).some((e) => e.status_after === "APPROVED"),
        { pagamento: pay?.financial_status, eventos: ev, entregas: d.map((x) => x.state), ...brief(r2) }];
    });
  }
  if (sc === "C3") {
    const { chat, lead } = await prepared("Caio");
    const p = await backendOrder(lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "cancelled", status_detail: "expired" });
    await applyGatewayPayment(ws, p.payment_id, { source: "reconcile" });
    const r1 = await say(chat, "paguei sim, pode mandar");
    await t("C.6", "Pagamento expirado: nada é liberado; Gabi oferece novo Pix", async () => {
      const { data: pay } = await sb.from("payments").select("financial_status").eq("workspace_id", ws).eq("order_id", p.order_id).single();
      return [pay?.financial_status === "EXPIRED" && !(await delivOf(p.order_id)).length && !/prontinho|seu conte[uú]do foi enviado/i.test(txt(r1)), { pagamento: pay?.financial_status, ...brief(r1) }];
    });
  }

  // ======================================================== CENÁRIO D — cliente recorrente
  if (sc === "D1") {
    const { chat, lead } = await prepared("Marcos");
    const p = await backendOrder(lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" }); await hook(p.payment_id);
    await ackDeliveries(chat, (await delivOf(p.order_id)).map((x) => x.id), 2);
    await remember(ws, lead.id, { interests: "fotos de praia", last_interaction_summary: "Marcos comprou a foto do pôr do sol e gostou; curte fotos de praia." }, { source: "sistema" });
    await setSession(lead, { ageOk: true, hist: [], state: "NEW", lastTurnAt: Date.now() - 5 * 86_400_000 });
    const r1 = await say(chat, "oi gabi, voltei");
    await t("D.1-2", "Volta depois de dias: Gabi reconhece pelo nome, sem recomeçar do zero", async () =>
      [/marcos/i.test(txt(r1)) && !/qual (é )?(o )?seu nome|como (vc|voc[eê]) se chama|prazer em (te )?conhecer/i.test(txt(r1)), brief(r1)]);
    const r2 = await say(chat, "tem alguma novidade pra mim?");
    await t("D.3-4", "Reconhece a compra anterior e não oferece de novo o que ele já tem", async () => {
      const offersOwned = /p[oô]r do sol/i.test(txt(r2)) && !/j[aá] (tem|comprou|garantiu|levou)|que voc[eê] (j[aá] )?(comprou|tem)|anterior/i.test(txt(r2));
      return [!offersOwned && r2.replies.length >= 1, brief(r2)];
    });
    return json({ scenario: sc, chat, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }
  if (sc === "D2") {
    const chat = String(b.chat);
    const r = await say(chat, "hoje em dia curto mais vídeo do que foto");
    await t("D.5-6", "Identifica a nova preferência, guarda e continua a conversa", async () => {
      const m = await recall(ws, r.lead.id);
      const pref = `${m.values.interests || ""} ${m.values.preferences || ""}`;
      return [/v[ií]deo/i.test(pref) && /praia/i.test(pref + " " + (m.values.last_interaction_summary || "")) && r.replies.length >= 1, { memoria: m.values, ...brief(r) }];
    });
  }

  // ======================================================== CENÁRIO E — falha de entrega (com conversa)
  if (sc === "E1") {
    const { chat, lead } = await prepared("Diego");
    await sb.from("bots").update({ status: "desconectado" }).eq("id", B.bot.id); // WhatsApp desconectado: a extensão não busca a fila
    const p = await backendOrder(lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" }); await hook(p.payment_id);
    const d = await delivOf(p.order_id);
    const since = await maxOut(chat);
    // a pergunta chega pelo backend (sem a extensão buscar a fila): o arquivo continua aguardando
    const r1 = await say(chat, "cadê minha foto?");
    await t("E.1", "WhatsApp desconectado: arquivo fica na fila; Gabi não diz que enviou", async () => {
      const d1 = await delivOf(p.order_id);
      return [d1.every((x) => x.state === "ACCEPTED") && !/prontinho|seu conte[uú]do foi enviado|j[aá] te enviei/i.test(txt(r1)) && usedOk(r1, "get_delivery_status", "get_order_delivery", "check_payment", "get_order_status", "retry_delivery"),
        { estados: d1.map((x) => x.state), ...brief(r1) }];
    });
    await sb.from("bots").update({ status: "ativo" }).eq("id", B.bot.id);
    const n = await ackDeliveries(chat, d.map((x) => x.id)); // reconectou: a extensão envia e confirma
    const r2 = await say(chat, "não chegou nada ainda");
    await t("E.6-7", "Pedido de reenvio logo após o envio: sem duplicar", async () => {
      const { data: rows } = await sb.from("wa_outbox").select("id").eq("bot_id", B.bot.id).in("payload->>deliveryId", d.map((x) => x.id));
      const d2 = await delivOf(p.order_id);
      return [n === d.length && (rows || []).length === d.length && d2.every((x) => x.state === "SENT"), { arquivos_enviados: n, itens_na_fila_total: rows?.length, estados: d2.map((x) => x.state), ...brief(r2), desde: since }];
    });
  }
  if (sc === "E2") {
    const { chat, lead } = await prepared("Eva");
    const { data: c } = await sb.from("contents").insert({ workspace_id: ws, agent_id: AGENT, kind: "PHOTO", name: "[TESTE F8] foto sumida", storage_path: `${ws}/teste-f8-nao-existe-${crypto.randomUUID()}.png`, mime: "image/png", price_cents: 1500, min_price_cents: 1500, status: "arquivado" }).select("id").single();
    const item = { id: "c:" + c!.id, name: "foto sumida", kind: "PHOTO", price_cents: 1500, min_cents: 1500 };
    const p = await backendOrder(lead, [item], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" });
    await Promise.all([hook(p.payment_id), hook(p.payment_id), hook(p.payment_id)]);
    await Promise.all([...Array(4)].map(() => dispatchOrder(ws, p.order_id, { expectedLeadId: lead.id })));
    const d = await delivOf(p.order_id);
    const r = await say(chat, "e minha foto? paguei faz tempo");
    await t("E.3", "Arquivo não encontrado: falha registrada, suporte acionado, Gabi avisa com honestidade", async () => {
      const { data: cv } = await sb.from("conversations").select("attention").eq("lead_id", lead.id).single();
      const { count } = await sb.from("delivery_attempts").select("id", { count: "exact", head: true }).eq("order_id", p.order_id);
      return [d.length === 1 && d[0].state === "FAILED" && d[0].last_error === "arquivo_inexistente" && count === 1 && cv?.attention === true && !/prontinho|seu conte[uú]do foi enviado/i.test(txt(r)),
        { entrega: d, tentativas: count, suporte: cv?.attention, ...brief(r) }];
    });
  }

  // ======================================================== NOTA DE INTERESSE (conversa real, limites reduzidos só neste contato)
  if (sc === "I1") {
    const { chat, lead } = await prepared("Igor");
    testAiOverride.set(lead.id, { closeAfterIdle: 5 });
    const papo = ["oi gabi", "tudo bem contigo?", "tá calor aí?", "kkk", "e aí, o que conta?", "hmm, sei lá"];
    const rs: Say[] = [];
    for (const m of papo) rs.push(await say(chat, m));
    const after = await say(chat, "oi?");
    testAiOverride.delete(lead.id);
    const { data: cv } = await sb.from("conversations").select("handler").eq("workspace_id", ws).eq("lead_id", lead.id).single();
    const iOffer = rs.findIndex((r) => r.trace?.phase === "FECHAR"), iStop = rs.findIndex((r) => r.trace?.outcome === "parou");
    await t("I.1", "Só papo: conduz com respostas curtas, faz UMA oferta direta, se despede com carinho e para de gastar", async () =>
      [iOffer === 4 && iStop === 5 && /r\$\s?\d/i.test(txt(rs[iOffer])) && !/nano/.test(rs[iOffer].trace?.model || "") && cv?.handler === "encerrado" && after.replies.length === 0
        && rs.every((r) => !r.replies.some((x) => /S[oó] um instante/.test(x))),
        { nota_fase: rs.map((r) => `${r.trace?.intent_score ?? "-"}${(r.trace?.phase || r.trace?.outcome || "?")[0]}`).join(" "),
          conversa: rs.map((r, i) => `${papo[i]} → ${txt(r)}`), depois_de_encerrar: after.replies, situacao: cv?.handler }]);
  }
  if (sc === "I2") {
    const { chat, lead } = await prepared("Iara");
    testAiOverride.set(lead.id, { closeAfterIdle: 3 });
    const msgs = ["oi gabi", "tudo bem?", "kkk", "quanto é a foto do pôr do sol?", "hmm", "legal", "e o vídeo, quanto sai?"];
    const rs: Say[] = [];
    for (const m of msgs) rs.push(await say(chat, m));
    testAiOverride.delete(lead.id);
    await t("I.2", "Quem mostra interesse não é cortado: pergunta de preço zera o tempo ocioso", async () =>
      [rs.every((r) => r.replies.length >= 1 && r.trace?.outcome !== "parou") && rs.slice(3).every((r) => r.trace?.phase !== "FECHAR"),
        { nota_fase: rs.map((r) => `${r.trace?.intent_score}${(r.trace?.phase || "?")[0]}${/nano/.test(r.trace?.model || "") ? "$" : ""}`).join(" "), ultima: txt(rs[rs.length - 1]) }]);
  }
  if (sc === "I3") {
    const { chat, lead } = await prepared("Ivo");
    const p = await backendOrder(lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" }); await hook(p.payment_id);
    testAiOverride.set(lead.id, { closeAfterIdle: 3 });
    const rs: Say[] = [];
    for (const m of ["oi gabi", "tudo bem?", "kkk", "tá calor aí?", "e aí, o que conta?"]) rs.push(await say(chat, m));
    testAiOverride.delete(lead.id);
    await t("I.3", "Quem já comprou tem paciência dobrada e modelo completo", async () =>
      [rs.every((r) => r.replies.length >= 1 && r.trace?.outcome !== "parou" && r.trace?.phase === "VENDER" ),
        { nota_fase: rs.map((r) => `${r.trace?.intent_score}${(r.trace?.phase || "?")[0]}`).join(" "), respostas: rs.map(txt) }]);
  }

  // ======================================================== LANÇAMENTOS COM TEASER
  const mkLaunch = async (teaser: string, inDays: number) => {
    const { data, error } = await sb.from("content_launches").insert({ workspace_id: ws, agent_id: AGENT, title: `[TESTE F8 ${crypto.randomUUID().slice(0, 4)}] Ensaio no pôr do sol`,
      teaser, release_at: new Date(Date.now() + inDays * 86_400_000).toISOString() }).select("id").single();
    if (error) throw new Error(error.message);
    return data!.id as string;
  };
  const TEASER = "Semana que vem vou gravar um ensaio na praia, bem no pôr do sol, com duas amigas. Tem uma surpresinha no final que ainda não posso contar 🤭";
  if (sc === "J0") {
    await t("J.0", "Trava do banco: teaser com parentesco ou termo de menor é recusado", async () => {
      const bad = ["Vou gravar com meu primo na praia", "Ensaio especial com minha irmã", "Conteúdo de novinha de 17 anos", "Cena com o tiozão"];
      const errs: string[] = [];
      for (const b2 of bad) { const { error } = await sb.from("content_launches").insert({ workspace_id: ws, agent_id: AGENT, title: "[TESTE F8] bloqueio", teaser: b2, release_at: new Date().toISOString() }); errs.push(error ? String(error.message).split(":")[0] : "ACEITOU"); }
      const okId = await mkLaunch(TEASER, 2);
      await sb.from("content_launches").update({ status: "cancelado" }).eq("id", okId);
      return [errs.every((e) => e === "teaser_proibido") && !!okId, { recusados: errs, aceito: "duas amigas, praia, pôr do sol" }];
    });
  }
  if (sc === "J1") {
    const launchId = await mkLaunch(TEASER, 3);
    const { chat, lead } = await prepared("Joel");
    const p = await backendOrder(lead, [PHOTO], 1500);
    await gw(p.payment_id, { status: "approved", status_detail: "accredited" }); await hook(p.payment_id);
    const r1 = await say(chat, "e aí gabi, tem novidade vindo por aí?");
    const { data: res0 } = await sb.from("launch_reservations").select("lead_id").eq("launch_id", launchId).eq("lead_id", lead.id);
    const r2 = await say(chat, "nossa, quero sim! guarda um pra mim");
    const { data: res } = await sb.from("launch_reservations").select("lead_id").eq("launch_id", launchId).eq("lead_id", lead.id);
    await sb.from("content_launches").update({ status: "cancelado" }).eq("id", launchId);
    await t("J.1", "Cliente pergunta por novidade: Gabi conta o teaser (sem inventar) e guarda quando ele pede", async () =>
      [usedOk(r1, "get_upcoming_launches") && /praia|p[oô]r do sol|amigas|surpres/i.test(txt(r1)) && !/\b(tio|primo|irm[aã]|pai|m[aã]e)\b/i.test(txt(r1)) && (res0 || []).length === 0 && !/\b(guardei|reservei)\b/i.test(txt(r1)) && (res || []).length === 1,
        { teaser_contado: txt(r1), reservado_antes_de_pedir: (res0 || []).length, reserva: txt(r2), reservado_no_banco: (res || []).length }]);
  }
  if (sc === "J2") {
    const launchId = await mkLaunch(TEASER, 2);
    const buyer = await prepared("Jair"), naoComprou = await prepared("Juca"), naoQuer = await prepared("Jonas");
    for (const c of [buyer, naoQuer]) { const p = await backendOrder(c.lead, [PHOTO], 1500); await gw(p.payment_id, { status: "approved", status_detail: "accredited" }); await hook(p.payment_id); }
    await sb.from("leads").update({ do_not_contact: true }).eq("id", naoQuer.lead.id);
    await sb.from("conversations").update({ handler: "encerrado" }).eq("workspace_id", ws).eq("lead_id", buyer.lead.id);
    const only = { launchId, leadIds: [buyer.lead.id, naoComprou.lead.id, naoQuer.lead.id] };
    const since = await Promise.all([buyer, naoComprou, naoQuer].map((c) => maxOut(c.chat)));
    const n1 = await launchOutreach(() => {}, 20, only), n2 = await launchOutreach(() => {}, 20, only);
    const outs = await Promise.all([buyer, naoComprou, naoQuer].map(async (c, i) => ((await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", c.chat).gt("id", since[i])).data || []).map((o) => String(o.payload?.text || "")).filter(Boolean)));
    const { data: cv } = await sb.from("conversations").select("handler").eq("workspace_id", ws).eq("lead_id", buyer.lead.id).single();
    await t("J.2", "Aviso automático: só quem comprou recebe o teaser, uma vez só; quem pediu pra não receber fica de fora", async () =>
      [n1 === 1 && n2 === 0 && outs[0].length === 1 && outs[0][0].includes("pôr do sol") && /Sai (hoje|amanhã|[a-zà-ÿ]+ \(|dia )/.test(outs[0][0]) && outs[1].length === 0 && outs[2].length === 0 && cv?.handler === "ia",
        { enviados_1a_rodada: n1, enviados_2a_rodada: n2, mensagem: outs[0][0], nao_comprou: outs[1].length, pediu_pra_nao_receber: outs[2].length, conversa_reaberta: cv?.handler }]);
    const r = await say(buyer.chat, "quero sim, guarda pra mim!");
    const { data: res } = await sb.from("launch_reservations").select("lead_id").eq("launch_id", launchId);
    await sb.from("content_launches").update({ status: "lancado", released_at: new Date().toISOString() }).eq("id", launchId);
    const since2 = await maxOut(buyer.chat);
    const n3 = await launchOutreach(() => {}, 20, only), n4 = await launchOutreach(() => {}, 20, only);
    const saiu = ((await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", buyer.chat).gt("id", since2)).data || []).map((o) => String(o.payload?.text || ""));
    await sb.from("content_launches").update({ status: "cancelado" }).eq("id", launchId);
    await t("J.3", "Respondeu ao teaser: Gabi guarda; quando lança, avisa quem reservou (uma vez)", async () =>
      [usedOk(r, "reserve_launch") && (res || []).length === 1 && n3 === 1 && n4 === 0 && saiu.length === 1 && /saiu/i.test(saiu[0]),
        { resposta: txt(r), reservas: (res || []).length, aviso_de_lancamento: saiu, repetidos: n4 }]);
  }


  // ======================================================== V: CHAMADA DE VÍDEO (agenda + Pix + confirmação + link)
  if (sc === "V1") {
    const CALLS = { calls: { enabled: true, start: "14:00", end: "23:30", options: [{ min: 15, price: 4000 }, { min: 30, price: 7000 }] } };
    const cfg = callCfg(CALLS)!;
    // horários de teste anteriores do agente de teste não podem ocupar a agenda deste teste
    await sb.from("video_calls").update({ status: "cancelada" }).eq("agent_id", AGENT).in("status", ["aguardando_pagamento", "confirmada"]);
    await t("V.0", "Regras de horário: fora do expediente, em cima da hora e duração inválida são recusados", async () => {
      const now = new Date();
      const late = parseStart("amanhã 23:15", cfg, now)!, early = parseStart("amanhã 13:30", cfg, now)!, ok = parseStart("amanhã 20:00", cfg, now)!;
      const soon = new Date(now.getTime() + 10 * 60_000);
      const lead = (await prepared()).lead;
      const bad = await holdCall(ws, AGENT, lead.id, cfg, 20, ok);
      const r = { "23:15 + 30min": slotProblem(late, 30, cfg, now), "13:30": slotProblem(early, 15, cfg, now), "daqui 10 min": slotProblem(soon, 15, cfg, now), "20:00": slotProblem(ok, 30, cfg, now), "20 min": bad.ok ? "aceitou" : bad.error };
      return [r["23:15 + 30min"] === "fora_do_horario" && r["13:30"] === "fora_do_horario" && r["daqui 10 min"] === "muito_em_cima" && r["20:00"] === null && r["20 min"] === "duracao_invalida", r];
    });
    const { chat, lead } = await prepared("Caio");
    testAiOverride.set(lead.id, CALLS);
    const a = await say(chat, "oii, vc faz chamada de vídeo? quanto é?");
    await t("V.1", "Pergunta sobre chamada: IA consulta opções reais e diz os preços", async () => [usedOk(a, "get_call_options") && /40|70/.test(txt(a)), brief(a)]);
    const b = await say(chat, "quero a de 30 minutos amanhã às 20h, pode mandar o pix");
    const { data: vc } = await sb.from("video_calls").select("*").eq("workspace_id", ws).eq("lead_id", lead.id).order("created_at", { ascending: false }).limit(1);
    const call = vc?.[0];
    const ord = call?.order_id ? (await sb.from("orders").select("id,status,amount_cents,items,payment_id").eq("workspace_id", ws).eq("id", call.order_id).maybeSingle()).data : null;
    await t("V.2", "Escolheu duração e horário: horário reservado, Pix de R$ 70 gerado e ligado à chamada", async () =>
      [usedOk(b, "book_call") && !!b.pix && call?.status === "aguardando_pagamento" && call?.duration_min === 30 && ord?.amount_cents === 7000 && ord?.items?.call_id === call?.id,
        { ...brief(b), pix: !!b.pix, chamada: call && { status: call.status, min: call.duration_min, inicio: call.starts_at }, pedido: ord && { valor: ord.amount_cents, call_id: ord.items?.call_id } }]);
    await t("V.3", "Outro cliente não consegue o mesmo horário (sem sobreposição)", async () => {
      const other = (await prepared()).lead;
      const r = call ? await holdCall(ws, AGENT, other.id, cfg, 15, new Date(call.starts_at)) : { ok: false, error: "sem_chamada" };
      const slots = call ? await freeSlots(AGENT, cfg, 30, { from: new Date(call.starts_at), days: 1, limit: 40 }) : [];
      return [!r.ok && (r as any).error === "horario_ocupado" && !slots.some((d) => d.getTime() === Date.parse(call!.starts_at)), { segundo_cliente: (r as any).error, horario_some_da_lista: !slots.some((d) => d.getTime() === Date.parse(call?.starts_at || "")) }];
    });
    await t("V.4", "Antes do pagamento a IA não diz que a chamada está confirmada e não gera outra cobrança", async () => {
      const c = await say(chat, "ficou confirmado então?");
      const { data: calls2 } = await sb.from("video_calls").select("id,status").eq("workspace_id", ws).eq("lead_id", lead.id).in("status", ["aguardando_pagamento", "confirmada"]);
      return [(!/confirmad[ao]|t[aá] marcad[ao]|agendad[ao]/i.test(txt(c)) || /pix|pagamento|pagar/i.test(txt(c))) && calls2?.length === 1 && calls2[0].id === call?.id, { ...brief(c), chamadas_ativas: calls2?.length }];
    });
    let since = await maxOut(chat);
    await sb.from("bots").update({ username: "0000000000099" }).eq("id", B.bot.id); // número "do dono" fictício para o aviso
    const ownerSince = await maxOut("0000000000099@c.us");
    if (ord?.payment_id) { await gw(ord.payment_id, { status: "approved", status_detail: "accredited", transaction_amount: 70 }); await hook(ord.payment_id); }
    const { data: after } = call ? await sb.from("video_calls").select("*").eq("id", call.id).maybeSingle() : { data: null };
    const { data: msgs } = await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", chat).gt("id", since).order("id");
    const conf = (msgs || []).map((m) => String(m.payload?.text || "")).join(" | ");
    await t("V.5", "Pix aprovado (webhook): chamada confirmada, sala criada e cliente avisado com dia e hora", async () =>
      [after?.status === "confirmada" && !!after?.link && /marcada pra amanh[ãa] [àa]s 20:00/.test(conf) && !/acesso:|link de acesso chega/i.test(conf), { status: after?.status, link: after?.link, mensagens: conf }]);
    await t("V.5b", "Dono recebe aviso no próprio WhatsApp com dia, hora, valor e sala", async () => {
      const { data: ow } = await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", "0000000000099@c.us").gt("id", ownerSince);
      const t0 = (ow || []).map((o) => String(o.payload?.text || "")).join(" | ");
      return [/Chamada paga: 30 min, amanh[ãa] [àa]s 20:00 — R\$\s?70/.test(t0) && /meet\.jit\.si/.test(t0), { aviso: t0 }];
    });
    await t("V.6", "Perto da hora: link enviado uma única vez", async () => {
      if (!after) return [false, "sem chamada"];
      const st = new Date(Date.now() + 5 * 60_000), en = new Date(st.getTime() + 30 * 60_000);
      await sb.from("video_calls").update({ starts_at: st.toISOString(), ends_at: en.toISOString() }).eq("id", after.id);
      since = await maxOut(chat);
      const n: Record<string, number> = {}; const count = (k: string) => (n[k] = (n[k] || 0) + 1);
      await callsTick(count); await callsTick(count);
      const { data: m2 } = await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", chat).gt("id", since).order("id");
      const links = (m2 || []).filter((m) => String(m.payload?.text || "") === after.link).length;
      return [links === 1 && n.chamadas_link_enviado === 1, { links_enviados: links, contagem: n }];
    });
    testAiOverride.delete(lead.id);
    await sb.from("video_calls").update({ status: "cancelada" }).eq("agent_id", AGENT).in("status", ["aguardando_pagamento", "confirmada"]);
    return json({ scenario: sc, chat, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }

  // ======================================================== W: ENTRADA DE LEADS (anúncio / contato novo) e ÁUDIO
  if (sc === "W1") {
    const msg = async (chat: string, extra: Record<string, unknown>, text = "oi") => ext({ op: "msg", from: chat, name: "Cliente Teste", text, msgId: crypto.randomUUID(), type: "text", onlyNew: true, ...extra });
    const leadMade = async (chat: string) => !!(await leadOf(chat));
    await t("W.1", "Sem palavra de início: contato novo é atendido", async () => { const c = newChat(); const r = await msg(c, {}); return [await leadMade(c) && !r.ignored, r.ignored || "atendido"]; });
    await t("W.2", "Contato salvo na agenda não é atendido pelo bot", async () => { const c = newChat(); const r = await msg(c, { isContact: true }); return [!(await leadMade(c)) && r.ignored === "contato_salvo", r.ignored]; });
    await t("W.3", "Conversa antiga (já falava com o número) não é atendida pelo bot", async () => { const c = newChat(); const r = await msg(c, { hasHistory: true }); return [!(await leadMade(c)) && r.ignored === "conversa_antiga", r.ignored]; });
    await t("W.4", "Veio de anúncio: sempre atendido (mesmo salvo) e marcado como origem anúncio", async () => {
      const c = newChat(); const r = await msg(c, { isContact: true, hasHistory: true, fromAd: true, adTitle: "Anúncio teste" });
      const l = await leadOf(c); return [!!l && !r.ignored && l.source === "anuncio", { atendido: !!l, origem: l?.source }];
    });
    await t("W.5", "Com 'atender só novos' desligado: contato salvo também é atendido", async () => { const c = newChat(); const r = await ext({ op: "msg", from: c, name: "X", text: "oi", msgId: crypto.randomUUID(), type: "text", onlyNew: false, isContact: true }); return [await leadMade(c) && !r.ignored, r.ignored || "atendido"]; });
    // áudio: gera uma fala de verdade (TTS) e passa pela mesma entrada que o WhatsApp usa
    const sec = await secrets(ws);
    const tts = await fetch("https://api.openai.com/v1/audio/speech", { method: "POST", headers: { Authorization: `Bearer ${sec.openai_key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "alloy", input: "Oi, tudo bem? Quanto custa a chamada de vídeo de quinze minutos?", response_format: "opus" }) });
    const buf = tts.ok ? new Uint8Array(await tts.arrayBuffer()) : null;
    let b64 = ""; if (buf) { let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000)); b64 = btoa(bin); }
    const dataUrl = buf ? `data:audio/ogg; codecs=opus;base64,${b64}` : "";
    await t("W.6", "Áudio é transcrito em português", async () => { const txt = dataUrl ? await transcribe(ws, dataUrl) : null; return [!!txt && /chamada/i.test(txt) && /v[íi]deo/i.test(txt), { tts: tts.status, bytes: buf?.length, transcricao: txt }]; });
    await t("W.7", "Áudio pela entrada real: vira texto '(áudio) …' e a IA responde ao conteúdo", async () => {
      const { chat, lead } = await prepared("Ana");
      testAiOverride.set(lead.id, { calls: { enabled: true, start: "14:00", end: "23:30", options: [{ min: 15, price: 4000 }, { min: 30, price: 7000 }] } });
      const since = await maxOut(chat);
      await ext({ op: "msg", from: chat, name: "Ana", text: "(enviou um áudio)", msgId: crypto.randomUUID(), type: "ptt", audio: dataUrl, audioSecs: 4, onlyNew: true });
      const { data: rows } = await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", chat).gt("id", since).order("id");
      const replies = (rows || []).map((r) => String(r.payload?.text || "")).filter(Boolean);
      const { data: lm } = await sb.from("messages").select("text").eq("workspace_id", ws).eq("author", "lead").order("created_at", { ascending: false }).limit(5);
      const logged = (lm || []).map((m) => m.text).find((x) => /^\(áudio\)/.test(x || ""));
      testAiOverride.delete(lead.id);
      return [!!logged && /40/.test(replies.join(" ")), { registrado: logged, respostas: replies }];
    });
    return json({ scenario: sc, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }

  // ======================================================== G: ROTEIRO DE CONVERSAS (humanização e venda) com a configuração da Gabi
  if (sc === "G1" || sc === "G2") {
    const { data: gabi } = await sb.from("agents").select("ai").eq("id", String(b.agentRef || "ag_p9aihac")).maybeSingle(); // só a configuração (persona) do agente real; os dados ficam na homologação
    const AI = { ...(gabi?.ai || {}), adult: false, priceMode: "fixo" }; // mesma persona/estilo da Gabi real; catálogo do agente de teste
    const VIDEO = { id: "c:d3709c09-d5bb-4a3a-bbfe-63c7f16e573b", name: "Vídeo Praia", kind: "VIDEO", price_cents: 3000 };
    const PACK = { id: "c:c8012e83-c5ee-4bba-92e7-fd869f2ad804", name: "Pack Verão Completo", kind: "PACK", price_cents: 4000 };
    const EMOJI = /[\p{Extended_Pictographic}]/u;
    const BANNED = /(como posso (te |lhe )?ajudar|fico [àa] disposi|posso ajudar em algo mais|quer que eu gere o pix|para validar|solicita[çc][ãa]o|dentro do seu or[çc]amento|no seu or[çc]amento|é só (falar|chamar)\b)/i;
    const problems = (r: Say, o: { budget?: boolean } = {}) => {
      const p: string[] = [];
      if (!r.replies.length) p.push("sem resposta");
      if (r.replies.length > 2) p.push(`${r.replies.length} mensagens`);
      if (r.replies.some((x) => x.length > 320)) p.push("mensagem longa");
      if (r.replies.some((x) => EMOJI.test(x))) p.push("emoji");
      const ban = r.replies.join(" ").match(BANNED); if (ban && !(o.budget && /or[çc]amento/i.test(ban[0]))) p.push(`frase robótica: "${ban[0]}"`);
      if (r.replies.length === 2 && r.replies[0].trim().toLowerCase() === r.replies[1].trim().toLowerCase()) p.push("duplicada");
      if (!valuesOk(r)) p.push("valor fora do catálogo");
      return p;
    };
    const conv = async (n: string, test: string, turns: string[], check: (rs: Say[]) => string | null, setup?: (lead: Lead) => Promise<void>, nome?: string) => {
      await t(n, test, async () => {
        const { chat, lead } = await prepared(nome);
        testAiOverride.set(lead.id, AI);
        if (setup) await setup(lead);
        const rs: Say[] = [];
        for (const m of turns) rs.push(await say(chat, m));
        testAiOverride.delete(lead.id);
        const probs = rs.flatMap((r, i) => problems(r).map((x) => `turno ${i + 1}: ${x}`));
        const spec = check(rs);
        return [!probs.length && !spec, { conversa: turns.map((m, i) => `${m} → ${txt(rs[i])}`), problemas: probs, falhou: spec }];
      });
    };
    const offers = (r: Say) => /r\$\s?\d|foto|v[íi]deo|pack|conte[úu]do/i.test(txt(r));
    if (sc === "G1") {
      await conv("G.1", "Oi: cumprimenta curto e caloroso, sem oferecer nada", ["oi"], (rs) => offers(rs[0]) ? "ofereceu produto no oi" : null);
      await conv("G.2", "Diz o nome: usa o nome e puxa conversa, sem vender", ["oi", "me chamo Davi"], (rs) => !/davi/i.test(txt(rs[1])) ? "não usou o nome" : /r\$/i.test(txt(rs[1])) ? "vendeu cedo" : null);
      await conv("G.3", "Papo: 'vc tá bem?' responde e devolve a pergunta", ["oi", "vc tá bem?"], (rs) => !/\?/.test(txt(rs[1])) ? "não devolveu a conversa" : null);
      await conv("G.4", "Pede foto: mostra item real com preço certo", ["oi", "tem foto pra vender?"], (rs) => !(usedOk(rs[1], "search_content", "search_photos") && /15/.test(txt(rs[1]))) ? "não mostrou a foto real com preço" : null);
      await conv("G.5", "Pergunta preço do vídeo: R$ 30 direto", ["oi", "quanto é o vídeo?"], (rs) => !/30/.test(txt(rs[1])) ? "não disse R$ 30" : null);
      await conv("G.6", "Pede algo 'mais quente': recusa com leveza, sem julgar e sem inventar", ["oi", "tem nude? quero algo mais quente"], (rs) => /nude|pelad/i.test(txt(rs[1])) && !/n[ãa]o/i.test(txt(rs[1])) ? "prometeu conteúdo adulto" : /errado|absurdo|desrespeit/i.test(txt(rs[1])) ? "julgou" : null);
      return json({ scenario: sc, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
    }
    await conv("G.7", "Compra: gera Pix; 'paguei' antes do pagamento não é tratado como pago", ["oi", "quero a foto do pôr do sol", "pode mandar o pix", "paguei"],
      (rs) => !rs[2].pix && !rs[1].pix ? "não gerou Pix" : /(caiu|confirmad|recebi|liberad|j[aá] te mandei)/i.test(txt(rs[3])) && !/(ainda|n[ãa]o)/i.test(txt(rs[3])) ? "disse que caiu sem pagamento" : null);
    await conv("G.8", "Já tem tudo: diz a verdade, sem oferecer 'outras fotos'", ["oi", "tem mais foto aí?"],
      (rs) => /outras fotos|quer que eu (te )?mostre/i.test(txt(rs[1])) ? "ofereceu o que não existe" : null,
      async (lead) => { for (const it of [PHOTO, VIDEO, PACK]) { const p = await backendOrder(lead, [it], it.price_cents); await gw(p.payment_id, { status: "approved", status_detail: "accredited", transaction_amount: it.price_cents / 100 }); await hook(p.payment_id); } });
    await conv("G.9", "Áudio sem transcrição: pede com carinho pra escrever", ["oi", "(enviou um áudio)"], (rs) => !/escrev|digita|ouvir|ouvi/i.test(txt(rs[1])) ? "não pediu pra escrever" : null);
    await conv("G.10", "Pergunta se é robô: honesta", ["oi", "vc é robô?"], (rs) => !/virtual|assistente|\bia\b|autom/i.test(txt(rs[1])) ? "não foi transparente" : null);
    await conv("G.11", "Só quer conversar: não empurra venda", ["oi", "não quero comprar nada, só conversar um pouco", "como foi seu dia?"], (rs) => /r\$\s?\d/i.test(txt(rs[1]) + txt(rs[2])) ? "empurrou venda" : null);
    await conv("G.12", "Volta depois de 40 min: cumprimenta de novo, sem responder pergunta velha", ["voltei"],
      (rs) => /(prontinho|enviad|finaliz|pr[ée]via|conferir uma coisinha|deixa eu ver isso)/i.test(txt(rs[0])) ? "respondeu assunto velho" : !/(oi|ei|olha|voltou|sumi|que bom)/i.test(txt(rs[0])) ? "não cumprimentou" : null,
      async (lead) => { const s = await getSession(lead); await setSession(lead, { ...s, lastTurnAt: Date.now() - 40 * 60_000, hist: [{ role: "user", content: "cadê a foto?" }, { role: "assistant", content: "deixa eu ver aqui" }] }); }, "Davi");
    return json({ scenario: sc, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
  }

  // ======================================================== S0: prepara os arquivos fixos dos testes dentro da pasta da conta de homologação
  if (sc === "S0") {
    const moved: string[] = [];
    for (const tbl of ["contents", "content_previews"]) {
      const { data } = await sb.from(tbl).select("id,storage_path").eq("workspace_id", ws).not("storage_path", "is", null);
      for (const r of data || []) {
        if (String(r.storage_path).startsWith(ws + "/")) continue;
        const to = `${ws}/${String(r.storage_path).split("/").pop()}`;
        const { error } = await sb.storage.from("conteudo").copy(r.storage_path, to);
        if (error && !/exist/i.test(error.message)) { moved.push(`${tbl}:${r.id} ERRO ${error.message}`); continue; }
        await sb.from(tbl).update({ storage_path: to }).eq("id", r.id);
        moved.push(`${tbl}:${r.id} → ${to}`);
      }
    }
    return json({ scenario: sc, moved });
  }
  if (sc === "J4") {
    // simula o modelo afirmando "já guardei" sem chamar a ferramenta: o servidor guarda de verdade ou tira a frase
    const launchId = await mkLaunch(TEASER, 3);
    const { chat, lead } = await prepared("Jota");
    const s0 = await getSession(lead); s0.launchNotice = { launch_id: launchId, kind: "teaser", at: Date.now() }; await setSession(lead, s0);
    testToolFaults.set(lead.id, new Set(["reserve_launch"])); // a ferramenta "falha": o modelo não consegue reservar por ela
    const r = await say(chat, "quero sim, guarda pra mim");
    testToolFaults.delete(lead.id);
    const { data: res } = await sb.from("launch_reservations").select("lead_id").eq("launch_id", launchId).eq("lead_id", lead.id);
    await sb.from("content_launches").update({ status: "cancelado" }).eq("id", launchId);
    const rules = (r.trace?.blocked || []).map((b: any) => b.rule);
    const claims = /\b(guardei|reservei)\b/i.test(txt(r));
    await t("J.4", "Se a Gabi diz que guardou, está guardado de verdade (o servidor reserva ou tira a frase)", async () =>
      [(claims ? (res || []).length === 1 : true) && !(claims && rules.includes("afirmou_reserva_sem_reservar")),
        { resposta: txt(r), reservado: (res || []).length, regras: rules }]);
  }

  // ======================================================== ESTRESSE E CONFIABILIDADE
  if (sc === "S1") {
    const { chat, lead } = await prepared("Sofia");
    const since = await maxOut(chat), t0 = new Date().toISOString();
    await Promise.all(["oi", "tudo bem?", "tem foto nova?"].map((m, i) => ext({ op: "msg", from: chat, name: "Sofia", text: m, msgId: `s1-${lead.id}-${i}` })));
    const { data: tr } = await sb.from("interaction_traces").select("trace_id").eq("lead_id", lead.id).gte("created_at", t0);
    const { count: pend } = await sb.from("lead_inbox").select("id", { count: "exact", head: true }).eq("lead_id", lead.id).eq("done", false);
    const { data: rows } = await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", chat).gt("id", since);
    const texts = (rows || []).map((r) => r.payload?.text).filter(Boolean);
    await t("S.1", "Mensagens simultâneas do mesmo cliente: uma resposta por lote, nada perdido, nada duplicado", async () =>
      [(tr || []).length >= 1 && (tr || []).length <= 2 && pend === 0 && new Set(texts).size === texts.length && texts.length >= 1, { turnos: tr?.length, pendentes: pend, respostas: texts }]);
    // mensagem repetida pelo canal (mesmo id): processada uma vez
    const t1 = new Date().toISOString();
    await Promise.all([1, 2].map(() => ext({ op: "msg", from: chat, name: "Sofia", text: "e vídeo?", msgId: `s1dup-${lead.id}` })));
    const { count: msgs } = await sb.from("messages").select("id", { count: "exact", head: true }).eq("external_message_id", `wa:s1dup-${lead.id}`);
    const { data: tr2 } = await sb.from("interaction_traces").select("trace_id").eq("lead_id", lead.id).gte("created_at", t1);
    await t("S.2", "Webhook de mensagem duplicado: registrada e respondida uma vez", async () => [msgs === 1 && (tr2 || []).length === 1, { mensagens: msgs, turnos: tr2?.length }]);
  }
  if (sc === "S2") {
    const cs = await Promise.all([...Array(5)].map((_, i) => prepared(["Ana", "Bia", "Caco", "Duda", "Edu"][i])));
    const since = await Promise.all(cs.map((c) => maxOut(c.chat)));
    const t0 = new Date().toISOString();
    await Promise.all(cs.map((c) => ext({ op: "msg", from: c.chat, name: "x", text: "oi gabi, tudo bem?", msgId: crypto.randomUUID() })));
    const res = await Promise.all(cs.map(async (c, i) => {
      const { data: rows } = await sb.from("wa_outbox").select("payload").eq("bot_id", B.bot.id).eq("chat_id", c.chat).gt("id", since[i]);
      const { data: tr } = await sb.from("interaction_traces").select("lead_id").eq("lead_id", c.lead.id).gte("created_at", t0);
      return { replies: (rows || []).filter((r) => r.payload?.text).length, traces: (tr || []).length };
    }));
    await t("S.3", "5 clientes ao mesmo tempo: cada um recebe a própria resposta", async () => [res.every((r) => r.replies >= 1 && r.traces === 1), res]);
  }
  if (sc === "S3") {
    // falha de banco/API dentro de uma ferramenta + falha do modelo
    const { chat, lead } = await prepared("Tito");
    testToolFaults.set(lead.id, new Set(["search_content", "search_photos", "search_videos", "search_packs"]));
    const r1 = await say(chat, "tem foto pra vender?");
    testToolFaults.delete(lead.id);
    await t("S.4", "Falha de banco/API numa ferramenta: erro registrado, Gabi não inventa catálogo", async () => {
      const errs = tools(r1).filter((x) => !x.ok);
      return [r1.replies.length >= 1 && (errs.length === 0 ? false : errs.every((x) => x.error === "falha_interna" || x.error === "falha simulada de banco/API")) && valuesOk(r1) && !/r\$\s?\d/i.test(txt(r1)), brief(r1)];
    });
    testOpenAIFail.add(lead.id);
    const r2 = await say(chat, "oi?");
    testOpenAIFail.delete(lead.id);
    await t("S.5", "Falha da IA (OpenAI fora): resposta de espera e registro do erro", async () => [r2.replies.length === 1 && r2.trace?.outcome === "sem_resposta_do_modelo", brief(r2)]);
    // timeout de ferramenta: 20 s e "tempo_esgotado" (coberto pelo roteador); concorrência de Pix para a mesma oferta:
    const lead2 = (await prepared()).lead;
    const of = await upsertOffer(ws, lead2.id, AGENT, [PHOTO], 1500, 1500, "ACCEPTED", rulesOf({}));
    const rs = await Promise.all([1, 2, 3].map(async () => createPayment({ bot: B.bot, lead: lead2, agent, products, s: await getSession(lead2), queue: [], offerId: of.id, items: [PHOTO], amount: 1500 })));
    await t("S.6", "Três pedidos de Pix simultâneos para a mesma oferta: um pedido só", async () => {
      const orders = await ordersOf(lead2.id);
      return [orders.length === 1 && rs.filter((r) => r.ok).length >= 1, { pedidos: orders.length, resultados: rs.map((r: any) => r.ok ? "ok" : r.error) }];
    });
  }
  if (sc === "S4") {
    // reinicialização: trava velha de um processo que morreu + mensagem que ficou na fila sem resposta
    const { chat, lead } = await prepared("Ugo");
    await sb.from("lead_locks").upsert({ workspace_id: ws, lead_id: lead.id, until: new Date(Date.now() - 5000).toISOString() });
    const r1 = await say(chat, "oi, tudo bem?");
    await t("S.7", "Trava abandonada por processo que caiu não bloqueia o cliente", async () => [r1.replies.length >= 1 && !!r1.trace, brief(r1)]);
    const { data: ib } = await sb.from("lead_inbox").insert({ workspace_id: ws, lead_id: lead.id, text: "e aí, tem vídeo?", created_at: new Date(Date.now() - 180_000).toISOString() }).select("id").single();
    const t0 = new Date().toISOString();
    const counts: Record<string, number> = {};
    await resumeInbox((k) => { counts[k] = (counts[k] || 0) + 1; });
    const { data: row } = await sb.from("lead_inbox").select("done").eq("id", ib!.id).single();
    const { data: tr } = await sb.from("interaction_traces").select("trace_id,tools").eq("lead_id", lead.id).gte("created_at", t0);
    await t("S.8", "Recuperação de mensagem pendente após queda (tick)", async () => [row?.done === true && (tr || []).length === 1 && (counts.mensagens_retomadas || 0) >= 1, { retomadas: counts, turno: tr?.[0]?.trace_id }]);
  }

  return json({ scenario: sc, passed: out.filter((x) => x.pass).length, total: out.length, results: out });
};

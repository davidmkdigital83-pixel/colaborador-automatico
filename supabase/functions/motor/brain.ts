// GABI_ORCHESTRATOR — cérebro central dos agentes de IA.
// Fluxo por mensagem: cliente → contexto → memória → (modelo decide intenção, estado e ação) → ferramentas reais
// (validadas no servidor) → resposta final escrita JÁ com o resultado das ferramentas → envio → registro → memória.
// A IA nunca confirma algo que uma ferramenta não confirmou: o resultado das ferramentas chega antes da resposta.
import { beforeTool, checkReply, factsOf, allowedValues, Blocked } from "./guard.ts";
import { remember, recall } from "./memory.ts";
import { buildLadder, nextStep, describe, Tier } from "./ladder.ts";
import { updateEngagement, PHASE_HINT, Phase } from "./engagement.ts";
import { upcomingLaunches, reserveLaunch } from "./launches.ts";
import { writeTrace, newTrace, TraceData } from "./trace.ts";
import { sb, send, logMsg, getAgent, secrets, getSession, setSession, createPix, fulfill, brl, fill, cancelJobs, batchStart, floorFor, mediaUrls, Bot, Lead, Out } from "./engine.ts";
import { agentLog, getMemory, saveMemory } from "./content.ts";
import { dispatchOrder, resolveFiles, retryDelivery, summary as deliverySummary } from "./delivery.ts";
import { listContents, priceOf, selectContent, getContent, publicView, getPackDetails, getContentPreview, previewFor, isAvailable, packFiles, stripId, Kind } from "./catalog.ts";
import { createPayment, getPaymentStatus, getPaymentDetails, cancelPayment, renewalCheck } from "./payment_adapter.ts";
import { rulesOf, calculateBundlePrice, validateOffer, counterFor, keyOf, upsertOffer, openOffer, recentlyRejected, event, setStage, ownedIds, cleanCombination,
  upsellFor, scheduleRecovery, schedulePayReminder, optOut, commercialMemory, raiseFor, surpriseSelection, Rules } from "./sales.ts";
import { identityOf, identityBlock, responseRules, stripEmoji } from "./identity.ts";
import { callCfg, freeSlots, holdCall, parseStart, whenLabel, local, nowLabel } from "./calls.ts";

export const INTENTS = ["GREETING", "INTRODUCTION", "GENERAL_CONVERSATION", "PERSONAL_QUESTION", "CONTENT_INTEREST", "PHOTO_REQUEST", "VIDEO_REQUEST",
  "PACK_REQUEST", "PRICE_INQUIRY", "NEGOTIATION", "PURCHASE_INTENT", "PAYMENT_QUESTION", "PAYMENT_CONFIRMATION", "DELIVERY_REQUEST", "POST_PURCHASE",
  "COMPLAINT", "OBJECTION", "CLOSING", "HUMAN_SUPPORT"] as const;
export const STATES = ["NEW", "GREETING", "IDENTIFICATION", "CONVERSATION", "INTEREST", "CONTENT_DISCOVERY", "OFFER", "NEGOTIATION", "ORDER", "PAYMENT",
  "DELIVERY", "POST_SALE", "CLOSED"] as const;
export const ACTIONS = ["CONTINUE_CONVERSATION", "ASK_QUESTION", "PRESENT_INFORMATION", "SEARCH_CONTENT", "PRESENT_OFFER", "NEGOTIATE", "CREATE_ORDER",
  "GENERATE_PAYMENT", "CHECK_PAYMENT", "DELIVER_CONTENT", "PROVIDE_SUPPORT", "CLOSE_CONVERSATION"] as const;

type Item = { id: string; kind: string; name: string; description?: string | null; price_cents: number; min_cents: number; files?: number };
type ToolLog = { tool: string; ok: boolean; ms: number; error?: string };
export type Turn = {
  bot: Bot; lead: Lead; agent: any; products: any[]; ai: any; s: any; sec: any; dry: boolean;
  queue: Out[]; tools: ToolLog[]; eng?: any; noNudge?: boolean; results?: { tool: string; res: any }[]; blocked?: Blocked[]; trace?: string; stop?: "minor"; catalog?: Item[]; shown?: Item[]; budget?: number; userText?: string; raisedThisTurn?: boolean;
};

/** Só para as rotas de teste: força opções do agente para um contato de teste (ex.: modo de preço). */
export const testAiOverride = new Map<string, Record<string, unknown>>();
/** Só para os testes da Fase 8: simula falha de API externa / banco numa ferramenta, ou do modelo, para um contato de teste. */
export const testToolFaults = new Map<string, Set<string>>();
export const testOpenAIFail = new Set<string>();
/** Números que o cliente disse (mensagem atual + últimas mensagens dele), em centavos. */
function customerNumbers(t: Turn) {
  const texts = [t.userText || "", ...(t.s.hist || []).filter((h: any) => h.role === "user").slice(-4).map((h: any) => h.content)];
  return new Set(texts.join(" ").replace(/\d+\s*anos/gi, "").match(/\d+(?:[.,]\d{1,2})?/g)?.map((x) => Math.round(Number(x.replace(",", ".")) * 100)) || []);
}

// ============================================================ CONTEXT ENGINE + MEMORY ENGINE
async function catalogOf(t: Turn): Promise<Item[]> {
  if (t.catalog) return t.catalog;
  const ai = t.ai;
  const legacy = t.products.filter((p) => (p.kind === "plan" ? (ai.allowPlans || [p.id]).includes(p.id) : (ai.allowPacks || [p.id]).includes(p.id)))
    .map((p) => ({ id: p.id, kind: p.kind === "plan" ? "PLAN" : "PRODUCT", name: p.name, description: p.description, price_cents: p.price_cents, min_cents: floorFor(ai, p) }));
  // Pricing Engine: preço vigente (promoção autorizada conta) e mínimo cadastrado; nada é alterado no banco pela IA
  const inv = (await listContents(t.lead.workspace_id, { agentId: t.bot.agent_id || null })).map((c) => ({ id: "c:" + c.id, kind: c.kind, name: c.name,
    description: c.description, price_cents: priceOf(c).current, min_cents: priceOf(c).minimum, files: c.files }));
  t.catalog = [...inv, ...legacy];
  const r = rulesOf(ai);
  // preço cadastrado vira só referência (preço base); mínimo por item = mínimo do agente (pack: por arquivo dentro dele)
  if (r.free) t.catalog = t.catalog.map((i) => ({ ...i, min_cents: r.freeMin * (i.kind === "PACK" ? Math.max(1, i.files || 1) : 1) }));
  return t.catalog;
}
/** retrieve_memory */
export const retrieveMemory = (ws: string, leadId: string) => getMemory(ws, leadId);
/** update_memory */
export const updateMemory = (ws: string, leadId: string, data: Record<string, unknown>) => saveMemory(ws, leadId, data);
/** get_purchase_history */
export async function getPurchaseHistory(ws: string, leadId: string) {
  const { data } = await sb.rpc("get_customer_purchases", { p_ws: ws, p_customer: leadId });
  return (data || []).slice(0, 5);
}
/** summarize_conversation — o resumo é escrito pelo modelo no fim de cada turno e guardado como memória de longo prazo */
export const summarizeConversation = (ws: string, leadId: string, summary: string) =>
  summary?.trim() ? saveMemory(ws, leadId, { last_interaction_summary: summary.trim().slice(0, 300) }) : Promise.resolve(0);

/** get_context — representação estruturada do contexto (curto prazo, longo prazo, compras, preferências, estado, pagamento). */
export async function getContext(t: Turn) {
  const ws = t.lead.workspace_id;
  const [memMeta, purchases, pending, cat, commercial] = await Promise.all([
    recall(ws, t.lead.id),
    getPurchaseHistory(ws, t.lead.id),
    sb.rpc("get_pending_orders", { p_ws: ws, p_customer: t.lead.id }).then((r) => (r.data || []).slice(0, 1)),
    catalogOf(t),
    t.dry ? Promise.resolve(null) : commercialMemory(ws, t.lead.id),
  ]);
  const owned = t.dry ? null : await ownedIds(ws, t.lead.id);
  const mem = memMeta.values;
  const { summary, ...longTerm } = { summary: mem.last_interaction_summary, ...mem };
  delete (longTerm as any).last_interaction_summary;
  const prefs = Object.fromEntries(Object.entries(mem).filter(([k]) => ["communication_style", "preferences", "interests"].includes(k)));
  return {
    customer: { name: mem.nome || null, whatsapp_profile_name: (/^\d+$/.test(t.lead.name || "") ? null : t.lead.name) || null, name_note: mem.nome ? undefined : "o nome do perfil do WhatsApp pode ser apelido ou de outra pessoa: NÃO chame a pessoa por ele; use o nome só depois que ela disser", channel: t.bot.platform, first_contact: (t.lead as any).started_at || null,
      age_confirmed: t.ai.adult ? !!t.s.ageOk : "não se aplica" },
    conversation_state: t.s.state || "NEW",
    short_term_memory: `últimas ${Math.min((t.s.hist || []).length, 16)} mensagens no histórico abaixo`,
    long_term_memory: longTerm,
    preference_memory: prefs,
    conversation_summary: summary || null,
    recent_launch_message: t.s.launchNotice && Date.now() - t.s.launchNotice.at < 3 * 86_400_000 ? { launch_id: t.s.launchNotice.launch_id, kind: t.s.launchNotice.kind,
      hint: t.s.launchNotice.kind === "teaser" ? "você contou um teaser de lançamento; se a pessoa quiser, use reserve_launch com este launch_id" : "você avisou que o lançamento saiu; se a pessoa quiser, siga a venda normal (o conteúdo já está no catálogo)" } : undefined,
    memory_notes: memMeta.stale.length || memMeta.changed.length ? {
      possibly_outdated: memMeta.stale.length ? memMeta.stale : undefined, // confirme com naturalidade antes de usar
      changed_recently: memMeta.changed.length ? memMeta.changed : undefined } : undefined,
    purchase_memory: purchases.map((p: any) => ({ order_id: p.order_id, title: p.title, paid: brl(p.agreed_amount), state: p.order_state })),
    last_paid_order: purchases[0] ? { order_id: purchases[0].order_id, title: purchases[0].title, delivery_state: purchases[0].order_state,
      hint: "se a pessoa perguntar se chegou/recebeu, consulte get_delivery_status deste pedido" } : undefined,
    discussed_items: t.s.discussed || [],
    last_offer: t.s.lastOffer ? { items: t.s.lastOffer.items, amount: brl(t.s.lastOffer.amount), accepted: !!t.s.lastOffer.accepted } : null,
    pending_order: pending[0] ? { order_id: pending[0].order_id, title: pending[0].title, amount: brl(pending[0].agreed_amount) } : null,
    previews_sent: (t.s.sent || []).length,
    commercial_memory: commercial,
    customer_budget_this_message: t.budget ? brl(t.budget) : undefined,
    greeting_hint: mem.nome && (t.s.hist || []).length <= 1
      ? `conversa recomeçando com cliente conhecido: cumprimente pelo nome (${mem.nome})` : undefined,
    returning_after_hours: t.s.lastTurnAt ? Math.round((Date.now() - t.s.lastTurnAt) / 3_600_000) || undefined : undefined,
    now_local: nowLabel({ offsetMin: -180 }),
    minutes_since_last_turn: t.s.lastTurnAt ? Math.round((Date.now() - t.s.lastTurnAt) / 60_000) : undefined,
    catalog_summary: { photos: cat.filter((c) => c.kind === "PHOTO").length, videos: cat.filter((c) => c.kind === "VIDEO").length,
      packs: cat.filter((c) => c.kind === "PACK").length, other: cat.filter((c) => !["PHOTO", "VIDEO", "PACK"].includes(c.kind)).length,
      new_for_this_customer: owned ? cat.filter((c) => String(c.id).startsWith("c:") && !owned.has(c.id)).length : undefined },
  };
}

// ============================================================ TOOL ROUTER
const reais = (c: number) => Math.round(c) / 100;
const pub = (i: Item) => ({ id: i.id, type: i.kind, name: i.name, description: i.description || undefined, price: brl(i.price_cents), files: i.files });
const needAge = (t: Turn) => (t.ai.adult && !t.s.ageOk ? { ok: false, error: "age_not_confirmed", hint: "pergunte (de leve) se a pessoa é maior de 18 e use register_age" } : null);

export const TOOL_SPECS = [
  { name: "register_age", description: "Registra a idade que a pessoa informou ou confirmou (ex.: 'tenho 25', 'sou maior'). Obrigatório antes de preços, prévias ou Pix quando o conteúdo é +18.", parameters: { type: "object", properties: { age: { type: "number", description: "idade em anos; use 18 se ela só disse que é maior de idade" } }, required: ["age"] } },
  { name: "search_content", description: "Seleciona opções reais do inventário para o que a pessoa pediu (tipo, termos, orçamento). Considera preferências, o que ela já comprou e o que já foi mostrado. Se nada couber no orçamento, devolve alternativas mais baratas. Use antes de falar de qualquer produto ou preço.", parameters: { type: "object", properties: { query: { type: "string", description: "palavras do pedido (ex.: 'praia', 'lingerie')" }, type: { type: "string", enum: ["PHOTO", "VIDEO", "PACK", "PLAN", "ANY"] }, max_price_reais: { type: "number", description: "orçamento da pessoa, se ela disse" } } } },
  { name: "search_photos", description: "Fotos à venda (preço vigente).", parameters: { type: "object", properties: { query: { type: "string" }, max_price_reais: { type: "number" } } } },
  { name: "search_videos", description: "Vídeos à venda (preço e duração).", parameters: { type: "object", properties: { query: { type: "string" }, max_price_reais: { type: "number" } } } },
  { name: "search_packs", description: "Packs à venda (quantidade de fotos e vídeos, preço).", parameters: { type: "object", properties: { query: { type: "string" }, max_price_reais: { type: "number" } } } },
  { name: "get_content_details", description: "Detalhes de um conteúdo pelo id (c:...).", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "get_pack_details", description: "O que vem exatamente num pack: lista de arquivos, quantos são, preço e economia em relação aos avulsos.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "get_content_preview", description: "Envia uma prévia grátis autorizada (nunca o arquivo pago). Com 'id', a prévia daquele conteúdo; sem 'id', a próxima disponível. Use quando a pessoa pedir para ver antes.", parameters: { type: "object", properties: { id: { type: "string" }, type: { type: "string", enum: ["PHOTO", "VIDEO"] } } } },
  { name: "calculate_offer", description: "Apresenta e negocia uma oferta (fica registrada). Sem valor: apresenta o preço. 'offered_reais' = valor que o cliente propôs (diz se aceita ou a contraproposta). 'budget_limit'=true quando o cliente diz que SÓ TEM aquele valor (traz alternativas que cabem). 'discount_request'=true quando pede desconto sem dizer valor. Com 2+ itens, aplica a regra de combo. Nunca invente valores.", parameters: { type: "object", properties: { item_ids: { type: "array", items: { type: "string" } }, offered_reais: { type: "number" }, budget_limit: { type: "boolean" }, discount_request: { type: "boolean" } }, required: ["item_ids"] } },
  { name: "build_bundle", description: "Monta uma combinação de 2+ conteúdos (ex.: fotos + vídeo, dois vídeos) com o preço de combo autorizado. Tira itens já comprados e itens que já vêm dentro de um pack da lista; avisa se um pack sai mais em conta.", parameters: { type: "object", properties: { item_ids: { type: "array", items: { type: "string" } } }, required: ["item_ids"] } },
  { name: "compare_products", description: "Compara 2+ conteúdos lado a lado (preço, quantidade de arquivos, duração, o que vem no pack, economia). Use quando a pessoa estiver em dúvida entre opções.", parameters: { type: "object", properties: { item_ids: { type: "array", items: { type: "string" } } }, required: ["item_ids"] } },
  { name: "get_upsell", description: "Depois de uma compra CONFIRMADA, sugere até 3 conteúdos complementares que a pessoa ainda não tem. Só use se a conversa permitir (pessoa satisfeita, interessada); nunca logo após uma recusa.", parameters: { type: "object", properties: {} } },
  { name: "register_decision", description: "Registra a decisão do cliente sobre a oferta: 'reject' (não quer), 'thinking' (vai pensar), 'cancel' (desistiu depois de pedir o Pix, antes de pagar).", parameters: { type: "object", properties: { decision: { type: "string", enum: ["reject", "thinking", "cancel"] }, reason: { type: "string" } }, required: ["decision"] } },
  { name: "set_contact_preference", description: "Use quando a pessoa pedir para não receber mais mensagens (stop_messages=true) ou voltar a receber (false).", parameters: { type: "object", properties: { stop_messages: { type: "boolean" } }, required: ["stop_messages"] } },
  { name: "generate_pix", description: "Cria o pedido e o Pix. amount_reais em REAIS (ex.: 30 para R$ 30,00). No modo valor livre, surprise=true (sem item_ids) gera o Pix de 'algo à altura do valor' — o sistema escolhe os conteúdos. SOMENTE depois que a pessoa aceitou claramente os itens e o valor. O valor tem que ser o preço (ou combo) ou um valor aprovado por calculate_offer. Se já houver Pix pendente dos mesmos itens, reenvia o mesmo (sem nova cobrança).", parameters: { type: "object", properties: { item_ids: { type: "array", items: { type: "string" } }, amount_reais: { type: "number" }, surprise: { type: "boolean" }, query: { type: "string", description: "no surpresa: o tipo de conteúdo que a pessoa quer" } }, required: ["amount_reais"] } },
  { name: "resend_pix", description: "Reenvia o Pix copia e cola do pedido pendente.", parameters: { type: "object", properties: {} } },
  { name: "check_payment", description: "Consulta o pagamento no sistema financeiro. Use quando a pessoa disser que pagou ou mandar comprovante. Só o resultado desta ferramenta confirma pagamento.", parameters: { type: "object", properties: { order_id: { type: "string" } } } },
  { name: "get_payment_details", description: "Dados da cobrança PIX do pedido (status financeiro, valor, validade).", parameters: { type: "object", properties: { order_id: { type: "string" } } } },
  { name: "cancel_payment", description: "Cancela no Mercado Pago o PIX pendente (quando a pessoa desistiu antes de pagar).", parameters: { type: "object", properties: { order_id: { type: "string" }, reason: { type: "string" } } } },
  { name: "renew_pix", description: "Gera um novo PIX para um pedido cujo PIX expirou ou foi cancelado (mesmos itens e valor, depois de validar).", parameters: { type: "object", properties: { order_id: { type: "string" } } } },
  { name: "get_order_status", description: "Situação de um pedido (pagamento e entregas).", parameters: { type: "object", properties: { order_id: { type: "string" } } } },
  { name: "send_photo", description: "Entrega uma foto de um pedido PAGO (o sistema valida o pagamento e o destinatário). Sem content_id: todas as fotos do pedido.", parameters: { type: "object", properties: { order_id: { type: "string" }, content_id: { type: "string" } } } },
  { name: "send_video", description: "Entrega um vídeo de um pedido PAGO.", parameters: { type: "object", properties: { order_id: { type: "string" }, content_id: { type: "string" } } } },
  { name: "send_pack", description: "Entrega todos os arquivos de um pack de um pedido PAGO (continua de onde parou, sem repetir).", parameters: { type: "object", properties: { order_id: { type: "string" }, pack_id: { type: "string" } } } },
  { name: "get_delivery_status", description: "Estado real da entrega de um pedido (ou de um arquivo).", parameters: { type: "object", properties: { order_id: { type: "string" }, content_id: { type: "string" } } } },
  { name: "get_order_delivery", description: "Resumo da entrega do pedido: cada arquivo e o estado.", parameters: { type: "object", properties: { order_id: { type: "string" } } } },
  { name: "retry_delivery", description: "Tenta de novo o que falhou. Se a pessoa diz que não recebeu um arquivo já enviado, use customer_reported_missing=true (1 reenvio controlado; o que já foi confirmado como entregue não é reenviado).", parameters: { type: "object", properties: { order_id: { type: "string" }, content_id: { type: "string" }, customer_reported_missing: { type: "boolean" } } } },
  { name: "get_customer_memory", description: "Lê a memória salva desta pessoa.", parameters: { type: "object", properties: {} } },
  { name: "save_customer_memory", description: "Salva fatos úteis que a pessoa contou (nome, preferências, interesses, estilo). Nunca dados sensíveis (documentos, endereço, saúde, dados bancários).", parameters: { type: "object", properties: { data: { type: "object", properties: { nome: { type: "string" }, preferences: { type: "string" }, interests: { type: "string" }, communication_style: { type: "string" }, relevant_information: { type: "string" } } } }, required: ["data"] } },
  { name: "get_call_options", description: "Chamada de vídeo: durações, preços e horários LIVRES de verdade. Use antes de falar de horário. Se a pessoa já disse um horário, passe em wanted ('amanhã 20:00', 'YYYY-MM-DD HH:MM') para conferir se está livre. day: 'hoje', 'amanhã', dia da semana ou 'YYYY-MM-DD' (opcional).", parameters: { type: "object", properties: { day: { type: "string" }, wanted: { type: "string" }, duration_min: { type: "number" } } } },
  { name: "book_call", description: "Reserva o horário escolhido pela pessoa e gera o Pix da chamada de vídeo. Só depois que ela escolheu duração e horário (de get_call_options) e topou o valor.", parameters: { type: "object", properties: { duration_min: { type: "number" }, start: { type: "string", description: "horário escolhido, 'YYYY-MM-DD HH:MM' no horário local" } }, required: ["duration_min", "start"] } },
  { name: "get_my_calls", description: "Chamadas de vídeo desta pessoa (marcadas ou aguardando pagamento).", parameters: { type: "object", properties: {} } },
  { name: "get_upcoming_launches", description: "Próximos lançamentos (conteúdos que ainda vão sair) com o teaser escrito pela dona. Use quando a pessoa perguntar por novidades ou quando for natural criar expectativa com quem já comprou.", parameters: { type: "object", properties: {} } },
  { name: "reserve_launch", description: "Guarda um lançamento para a pessoa (ela será avisada quando sair).", parameters: { type: "object", properties: { launch_id: { type: "string" } }, required: ["launch_id"] } },
  { name: "request_delivery_support", description: "Chama uma pessoa da equipe para resolver uma entrega com problema.", parameters: { type: "object", properties: { order_id: { type: "string" }, reason: { type: "string" } }, required: ["reason"] } },
  { name: "request_human_support", description: "Passa a conversa para uma pessoa da equipe (pedido explícito, reclamação, reembolso, problema que você não resolve).", parameters: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] } },
];

async function orderFor(t: Turn, orderId?: string) {
  let q = sb.from("orders").select("*").eq("workspace_id", t.lead.workspace_id).eq("lead_id", t.lead.id);
  q = orderId ? q.eq("id", orderId) : q.in("status", ["pendente", "pago", "divergente"]).order("created_at", { ascending: false }).limit(1);
  const { data } = await q.maybeSingle();
  return data as any;
}

/** Itens vendáveis dentro de um orçamento (o mínimo cabe), com o valor que pode ser cobrado; registra a oferta para poder virar Pix. */
async function budgetAlternatives(t: Turn, budget: number, exclude: string[] = []) {
  const ws = t.lead.workspace_id;
  const owned = t.dry ? new Set<string>() : await ownedIds(ws, t.lead.id);
  const cat = await catalogOf(t);
  const alts = cat.filter((c) => !exclude.includes(c.id) && !owned.has(c.id) && c.kind !== "PLAN" && c.min_cents <= budget)
    .sort((a, b) => b.price_cents - a.price_cents).slice(0, 2);
  const out = [];
  for (const c of alts) {
    const value = Math.min(c.price_cents, Math.max(budget, c.min_cents));
    if (!t.dry) {
      const of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, [c], c.price_cents, value, value < c.price_cents ? "NEGOTIATING" : "PRESENTED", rulesOf(t.ai), { customer: budget, type: "ALTERNATIVE" });
      await event(ws, t.lead.id, of.id, "ORCAMENTO_BAIXO", "alternative", budget, value, { itens: [c.name] });
      await setStage(ws, t.lead.id, "NEGOTIATING", "alternativa no orçamento", of.id);
    }
    t.s.lastOffer = { items: [c.id], amount: value, accepted: false };
    out.push({ ...pub(c), price_for_budget: brl(value), price_for_budget_reais: reais(value) });
    break; // uma alternativa por vez (decisão da pessoa antes de outra)
  }
  return out;
}
/** Pack existente que já contém todos os itens pedidos e sai mais barato que a soma. */
async function cheaperPackFor(t: Turn, ids: string[], total: number) {
  const cat = await catalogOf(t);
  const packs = cat.filter((c) => c.kind === "PACK" && c.price_cents < total && !ids.includes(c.id));
  if (!packs.length) return undefined;
  const files = await packFiles(t.lead.workspace_id, packs.map((p) => stripId(p.id)));
  const p = packs.find((pk) => ids.every((id) => (files.get(stripId(pk.id)) || []).some((f) => "c:" + f.id === id)));
  return p ? { ...pub(p), saves: brl(total - p.price_cents) } : undefined;
}

// ============================================================ VALOR LIVRE (o cliente diz quanto paga; nunca perder a venda)
const up5 = (c: number) => Math.ceil(c / 500) * 500;
/** Valor livre: se a lista tem um pack E itens que estão dentro dele, fica com os itens pedidos e tira o pack (não dá conteúdo a mais sem querer). */
async function dropOverlappingPacks(t: Turn, list: Item[]) {
  const packs = list.filter((i) => i.kind === "PACK");
  if (!packs.length || packs.length === list.length) return list;
  const files = await packFiles(t.lead.workspace_id, packs.map((p) => stripId(p.id)));
  const listed = new Set(list.map((i) => i.id));
  const drop = new Set(packs.filter((p) => (files.get(stripId(p.id)) || []).some((f) => listed.has("c:" + f.id))).map((p) => p.id));
  return drop.size ? list.filter((i) => !drop.has(i.id)) : list;
}
/** Conteúdos extras (fotos/vídeos que a pessoa ainda não tem, fora dos packs escolhidos) cujos preços base cabem na sobra. */
async function fillToValue(t: Turn, chosen: Item[], remaining: number) {
  const ws = t.lead.workspace_id;
  const owned = await ownedIds(ws, t.lead.id);
  const packs = chosen.filter((i) => i.kind === "PACK").map((i) => stripId(i.id));
  const inside = new Set<string>();
  if (packs.length) for (const fs of (await packFiles(ws, packs)).values()) for (const f of fs) inside.add("c:" + f.id);
  const ids = new Set(chosen.map((i) => i.id));
  const pool = (await catalogOf(t)).filter((c) => (c.kind === "PHOTO" || c.kind === "VIDEO") && c.id.startsWith("c:") && !ids.has(c.id) && !owned.has(c.id) && !inside.has(c.id))
    .sort((a, b) => b.price_cents - a.price_cents);
  const out: Item[] = [];
  for (const c of pool) if (c.price_cents <= remaining) { out.push(c); remaining -= c.price_cents; }
  return out;
}
async function freeOffer(t: Turn, list: Item[], ids: string[], args: any, rules: Rules) {
  const ws = t.lead.workspace_id;
  const base = list.reduce((a, i) => a + i.price_cents, 0), floor = list.reduce((a, i) => a + i.min_cents, 0);
  const names = list.map((i) => i.name), key = keyOf(ids);
  let offered = args.offered_reais == null ? null : Math.round(Number(args.offered_reais) * 100);
  t.s.free = t.s.free || { raised: {}, suggested: {} };
  // a IA não inventa a proposta do cliente (exceção: o valor de um degrau que o próprio sistema ofereceu para esses itens)
  if (offered != null && !customerNumbers(t).has(offered) && offered !== t.s.free.suggested[key]) offered = null;
  const owned0 = t.dry ? new Set<string>() : await ownedIds(ws, t.lead.id);
  const pool = (await catalogOf(t)).filter((c) => c.id.startsWith("c:") && !owned0.has(c.id));
  const ladder = buildLadder(pool, rules.freeMin, list);
  const offerStep = (tier: Tier | null) => { if (tier) t.s.free.suggested[keyOf(tier.items.map((i) => i.id))] = tier.price_cents; return describe(tier) || undefined; };
  const save = async (value: number, status: "PRESENTED" | "NEGOTIATING" | "ACCEPTED", situation: string, decision: string) => {
    t.s.lastOffer = { items: ids, amount: value, accepted: status === "ACCEPTED" };
    if (t.dry) return null;
    const of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, list, base, value, status, rules, { customer: offered, type: list.length > 1 ? "BUNDLE" : undefined });
    await event(ws, t.lead.id, of.id, situation, decision, offered, value, { itens: names, modo: "valor_livre" });
    await setStage(ws, t.lead.id, status === "ACCEPTED" ? "OFFER_ACCEPTED" : status === "NEGOTIATING" ? "NEGOTIATING" : "OFFER_PRESENTED", situation.toLowerCase(), of.id);
    if (status !== "ACCEPTED") await scheduleRecovery(ws, t.lead.id, t.bot.id, of.id, rules); else await cancelJobs(ws, "retomada", "leadId", t.lead.id);
    return of;
  };
  if (offered == null) {
    const chosen = t.s.free.suggested[key];
    if (chosen) { // a pessoa escolheu um degrau que a Gabi mostrou: vale o preço do degrau
      const wants = /\b(quero|manda|mande|fecha|fechado|fechou|pode (ser|mandar|gerar)|bora|topo|aceito|vou querer|esse|essa|pix)\b/i.test(t.userText || "");
      await save(chosen, wants ? "ACCEPTED" : "PRESENTED", wants ? "ACEITACAO" : "OFERTA_APRESENTADA", "ladder_step");
      return { ok: true, mode: "valor_livre", accept: wants, items: names, item_ids: ids, price: brl(chosen), price_reais: chosen / 100, worth: base > chosen ? brl(base) : undefined,
        next: wants ? `a pessoa escolheu este degrau: gere o Pix com generate_pix(item_ids destes itens, amount_reais=${chosen / 100})` : `confirme; se a pessoa topar, generate_pix(item_ids destes itens, amount_reais=${chosen / 100})` };
    }
    await save(base, "PRESENTED", "OFERTA_APRESENTADA", "present_price");
    const up = offerStep(nextStep(ladder, base, list.length));
    return { ok: true, mode: "valor_livre", items: names, price: brl(base), next_step: up,
      hint: `diga o preço de forma direta e leve (ex.: "essa sai por ${brl(base)} 😊").` + (up ? ` Se fizer sentido, mostre UMA vez o próximo degrau: com ${up.price} vai ${up.includes}${up.worth ? ` (vale ${up.worth})` : ""}.` : "") + " Não fale de mínimo." };
  }
  if (offered < floor) {
    t.s.free.suggested[key] = floor;
    const of = await save(floor, "NEGOTIATING", "CONTRAPROPOSTA", "ladder_entry");
    return { ok: true, offer_id: of?.id, accept: false, items: names, step_for_this_value: { includes: names.join(" + "), price: brl(floor), price_reais: floor / 100 },
      hint: `não diga "não", "não rola" nem "mínimo": diga o que fecha, ex.: "com ${brl(floor)} ${list.length > 1 ? "eles já são seus" : "ela já é sua"} 😊". Se a pessoa topar, calculate_offer com offered_reais=${floor / 100} e gere o Pix.` };
  }
  // o preço já foi dito: quem oferece o preço (ou mais) leva — sem pedir mais; acima do preço, vai conteúdo extra à altura no Pix
  if (offered >= base) {
    const of = await save(offered, "ACCEPTED", "ACEITACAO", offered > base ? "accept_above_price" : "accept_price");
    return { ok: true, offer_id: of?.id, accept: true, items: names, amount: brl(offered), amount_reais: offered / 100,
      next: offered > base ? "aceite: é mais que o preço, então vai conteúdo extra à altura junto. Se a pessoa confirmar, gere o Pix com esse valor" : "aceite e, se a pessoa confirmar, gere o Pix com esse valor" };
  }
  const suggested = t.s.free.suggested[key];
  // cliente firme ("50 mesmo", "só tenho 16", "fecha nos 20", "no máximo 30"): aceita direto, sem tentar subir
  const firm = new RegExp(`(\\b${offered / 100}\\s*(reais|conto|pila)?\\s*mesmo|s[oó]\\s+(tenho\\s+|posso\\s+)?(uns\\s+)?${offered / 100}\\b|no\\s+m[aá]ximo\\s+${offered / 100}\\b|fecha(r|mos)?\\s+(nos?|em|por)\\s+${offered / 100}\\b|n[aã]o[,.!\\s]+(s[oó]\\s+)?${offered / 100}\\b)`, "i").test(t.userText || "");
  if (firm) {
    const of = await save(offered, "ACCEPTED", "ACEITACAO", "accept_firm");
    return { ok: true, offer_id: of?.id, accept: true, items: names, amount: brl(offered), amount_reais: offered / 100, next: "a pessoa foi firme no valor: aceite e, se ela pediu o Pix, gere com esse valor" };
  }
  // uma tentativa de subir por negociação (não por item): se já tentou nas últimas 2 h, aceita o valor da pessoa
  const raised = t.s.free.raised[key] ?? (t.s.free.lastRaiseAt && Date.now() - t.s.free.lastRaiseAt < 2 * 3_600_000 ? t.s.free.lastRaise : undefined);
  // já houve uma tentativa de subir (ou a pessoa topou o combo sugerido): aceita o valor dela — não perde a venda
  if ((suggested && offered >= suggested) || raised != null) {
    const of = await save(offered, "ACCEPTED", "ACEITACAO", raised != null && offered < raised ? "accept_customer_value" : "accept");
    return { ok: true, offer_id: of?.id, accept: true, items: names, amount: brl(offered), amount_reais: offered / 100, next: "se a pessoa confirmar, gere o Pix com esse valor (item_ids destes itens)" };
  }
  // primeira proposta abaixo do preço: o valor dela já compra o que pediu (nunca "não"); mostra UMA vez o próximo degrau
  t.s.free.raised[key] = offered; t.s.free.lastRaise = offered; t.s.free.lastRaiseAt = Date.now(); t.raisedThisTurn = true;
  const up = offerStep(nextStep(ladder, offered, list.length));
  const of = await save(offered, "NEGOTIATING", "CONTRAPROPOSTA", "ladder_next_step");
  return { ok: true, offer_id: of?.id, accept: false, situation: "ESCADA", items: names, this_value_buys: { includes: names.join(" + "), price: brl(offered), price_reais: offered / 100 },
    next_step: up,
    hint: `não diga "não", "não rola", "baixo" nem "mínimo". Diga que com ${brl(offered)} ${list.length > 1 ? "eles são" : "ela é"} dela` + (up ? ` e mostre UMA vez o próximo degrau: "com ${up.price} já vai ${up.includes}"${up.worth ? ` (vale ${up.worth})` : ""}. Deixe a pessoa escolher.` : ".")
      + ` Se ela ficar com ${brl(offered)}: calculate_offer com offered_reais=${offered / 100} e gere o Pix. Se escolher o degrau: calculate_offer com os item_ids do degrau.` };
}
async function freeSurprisePix(t: Turn, args: any) {
  const ws = t.lead.workspace_id, rules = rulesOf(t.ai), said = customerNumbers(t);
  let amount = Math.round(Number(args.amount_reais) * 100);
  if (!said.has(amount) && said.has(Number(args.amount_reais))) amount = Number(args.amount_reais); // veio em centavos
  if (!Number.isFinite(amount) || amount < rules.freeMin) return { ok: false, error: "abaixo_do_minimo", hint: `o mínimo é ${brl(rules.freeMin)}` };
  const approved = said.has(amount) || (t.s.lastOffer?.surprise && t.s.lastOffer.amount === amount);
  if (!approved) {
    const tier = Object.entries(t.s.free?.suggested || {}).find(([, v]) => v === amount);
    return { ok: false, error: "valor_nao_aprovado", hint: tier ? `esse valor é de um degrau com itens definidos: use generate_pix com item_ids=${JSON.stringify(tier[0].split("+"))} e amount_reais=${amount / 100} (sem surprise)` : "use o valor que a pessoa disse" };
  }
  if (t.dry) { t.s.dryCharge = { items: ["surpresa"], amount: amount / 100 }; return { ok: true, simulated: true, amount: brl(amount) }; }
  // já existe PIX pendente desse cliente com esse valor → reenvia o mesmo (sem nova cobrança)
  const { data: o } = await sb.from("orders").select("id,pix_code,amount_cents,bump_cents").eq("workspace_id", ws).eq("lead_id", t.lead.id).eq("status", "pendente")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (o && o.amount_cents + (o.bump_cents || 0) === amount) { t.queue.push({ text: o.pix_code }); return { ok: true, existing_order: true, order_id: o.id, amount: brl(amount), pix_sent_after_your_message: true, hint: "já havia um PIX desse valor aguardando pagamento; reenviei o mesmo" }; }
  const mem = await retrieveMemory(ws, t.lead.id);
  const sel = await surpriseSelection(ws, t.lead.id, await catalogOf(t), amount, [args.query, mem.preferences, mem.interests].filter(Boolean).join(" "));
  if (!sel.items.length) return { ok: false, error: "sem_conteudo_disponivel", hint: "a pessoa já tem tudo; não cobre" };
  const ids = sel.items.map((i) => i.id);
  const of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, sel.items, sel.base_total, amount, "ACCEPTED", rules, { type: "SURPRISE", customer: amount });
  await event(ws, t.lead.id, of.id, "ACEITACAO", "surprise", amount, amount, { itens: sel.items.map((i) => i.name), base: sel.base_total, modo: "valor_livre" });
  await setStage(ws, t.lead.id, "OFFER_ACCEPTED", "aceitou valor surpresa", of.id);
  await cancelJobs(ws, "lembrete", "leadId", t.lead.id);
  await cancelJobs(ws, "retomada", "leadId", t.lead.id);
  const pr = await createPayment({ bot: t.bot, lead: t.lead, agent: t.agent, products: t.products, s: t.s, queue: t.queue, offerId: of.id, amount, description: "Conteúdo exclusivo",
    items: sel.items.map((i) => ({ id: i.id, name: i.name, kind: i.kind, price_cents: Math.min(i.price_cents, amount) })) });
  if (!pr.ok) return { ok: false, error: pr.error, hint: "diga que vai verificar e já volta" };
  await schedulePayReminder(ws, t.lead.id, t.bot.id, pr.payment.order_id, rules);
  t.s.lastOffer = { items: ids, amount, accepted: true, surprise: true };
  return { ok: true, order_id: pr.payment.order_id, payment_status: pr.payment.payment_status, amount: brl(amount), contents: sel.items.length, pix_sent_after_your_message: true,
    hint: "NÃO diga quais conteúdos são: diga que vai mandar algo à altura do valor assim que o pagamento cair. Pagamento ainda NÃO confirmado." };
}

async function resolveItems(t: Turn, raw: any): Promise<{ list: Item[]; ids: string[] } | { ok: false; error: string; valid_ids?: string[] }> {
  const cat = await catalogOf(t);
  const ids = [...new Set((Array.isArray(raw) ? raw : []).map(String))] as string[];
  const list = ids.map((id) => cat.find((c) => c.id === id)).filter(Boolean) as Item[];
  if (!list.length || list.length !== ids.length) return { ok: false, error: "item_invalido", valid_ids: cat.slice(0, 15).map((c) => c.id) };
  return { list, ids };
}

export async function runTool(t: Turn, name: string, args: any): Promise<any> {
  const ws = t.lead.workspace_id;
  switch (name) {
    case "register_age": {
      const age = Math.floor(Number(args.age));
      if (!Number.isFinite(age) || age < 1 || age > 120) return { ok: false, error: "idade_invalida" };
      if (age < 18) {
        t.stop = "minor";
        if (!t.dry) {
          await sb.from("leads").update({ blocked: true }).eq("workspace_id", ws).eq("id", t.lead.id);
          await sb.from("conversations").update({ handler: "encerrado", attention: true }).eq("workspace_id", ws).eq("lead_id", t.lead.id);
        }
        return { ok: true, minor: true, instruction: "encerre com educação: só atende maiores de 18" };
      }
      t.s.ageOk = true;
      return { ok: true, age_confirmed: true };
    }
    case "search_content": case "search_photos": case "search_videos": case "search_packs": {
      const g = needAge(t); if (g) return g;
      const type = name === "search_photos" ? "PHOTO" : name === "search_videos" ? "VIDEO" : name === "search_packs" ? "PACK" : String(args.type || "ANY").toUpperCase();
      const budget = args.max_price_reais ? Math.round(Number(args.max_price_reais) * 100) : (t.budget || 0);
      if (type === "PLAN") {
        const plans = (await catalogOf(t)).filter((i) => ["PLAN", "PRODUCT"].includes(i.kind) && (!budget || i.price_cents <= budget));
        return { ok: true, options: plans.slice(0, 10).map(pub) };
      }
      const mem = await retrieveMemory(ws, t.lead.id);
      const sel = await selectContent(ws, { query: String(args.query || ""), kind: (["PHOTO", "VIDEO", "PACK"].includes(type) ? type : "ANY") as Kind | "ANY",
        budgetCents: budget || undefined, preferences: [mem.preferences, mem.interests].filter(Boolean).join(" "), presented: t.s.discussed || [], leadId: t.lead.id,
        agentId: t.bot.agent_id || null, limit: 6 });
      // planos/produtos avulsos antigos continuam aparecendo na busca geral
      const legacy = type === "ANY" ? (await catalogOf(t)).filter((i) => ["PLAN", "PRODUCT"].includes(i.kind) && (!budget || i.price_cents <= budget)).slice(0, 3).map(pub) : [];
      const fmt = (o: any) => ({ id: o.content_id, type: o.content_type, name: o.title, description: o.description, price: brl(o.price_cents),
        was: o.original_price_cents ? brl(o.original_price_cents) : undefined, duration_seconds: o.duration_seconds, files: o.files, already_shown: o.already_presented, why: o.why });
      for (const o of sel.options.slice(0, 5)) if (!(t.s.discussed || []).includes(o.content_id)) t.s.discussed = [...(t.s.discussed || []), o.content_id].slice(-10);
      const cat = await catalogOf(t);
      t.shown = [...(t.shown || []), ...sel.options.map((o) => cat.find((c) => c.id === o.content_id)).filter(Boolean) as Item[]];
      // orçamento declarado e nada cabe pelo preço: oferece UMA opção vendável dentro do valor (respeitando o mínimo)
      if (!sel.options.length && !sel.alternatives.length && type !== "PLAN") {
        const own = await ownedIds(ws, t.lead.id);
        const left = (await catalogOf(t)).filter((c) => String(c.id).startsWith("c:") && !own.has(c.id) && (type === "ANY" || c.kind === type));
        if (!left.length) return { ok: true, options: [], customer_already_has_everything: true,
          hint: "não existe mais nada desse tipo que a pessoa ainda não tenha. Diga isso com leveza e verdade (ex.: \"por enquanto vc já tem tudo que eu postei 😅\"). NÃO ofereça \"outras fotos\" nem fale de orçamento. Se houver lançamento (get_upcoming_launches), conte a novidade." };
      }
      const inBudget = budget && sel.budget_insufficient ? await budgetAlternatives(t, budget) : [];
      if (inBudget.length) return { ok: true, customer_budget: brl(budget), nothing_at_list_price: true, option_for_budget: inBudget[0],
        hint: `a pessoa tem ${brl(budget)}: apresente esta opção por ${inBudget[0].price_for_budget} e espere a decisão (não pergunte se quer ver algo mais barato)` };
      if (rulesOf(t.ai).free) return { ok: true, mode: "valor_livre", options: sel.options.map((o: any) => ({ ...fmt(o), was: undefined })),
        hint: "valor livre: se perguntarem o preço, diga o preço do item; se oferecerem menos, negocie com calculate_offer (não fale de mínimo)" };
      return { ok: true, options: [...sel.options.map(fmt), ...legacy], alternatives: sel.alternatives.map(fmt), budget_insufficient: sel.budget_insufficient || undefined,
        no_match_for_query: sel.matched_query === false || undefined, already_purchased: sel.already_purchased.length ? sel.already_purchased : undefined,
        hint: sel.budget_insufficient ? "nada cabe no orçamento: ofereça a alternativa mais barata" : sel.matched_query === false ? "não há conteúdo com esses termos: diga isso e mostre o que existe" : undefined };
    }
    case "get_content_details": {
      const g = needAge(t); if (g) return g;
      const c = await getContent(ws, String(args.id || ""));
      if (!c || c.is_preview) { const i = (await catalogOf(t)).find((x) => x.id === String(args.id)); return i ? { ok: true, item: pub(i) } : { ok: false, error: "item_nao_encontrado" }; }
      if (c.kind === "PACK") return { ok: true, item: await getPackDetails(ws, c.id) };
      return { ok: true, item: { ...publicView(c), price: brl(priceOf(c).current), has_preview: !!(await previewFor(ws, c.id)) }, available: isAvailable(c) };
    }
    case "get_pack_details": {
      const g = needAge(t); if (g) return g;
      const d = await getPackDetails(ws, String(args.id || ""));
      if (!d) return { ok: false, error: "pack_nao_encontrado" };
      return { ok: true, pack: { ...d, price: brl(d.price_cents), separate_price: brl(d.separate_price_cents), savings: d.savings_cents ? brl(d.savings_cents) : undefined } };
    }
    case "get_content_preview": case "send_preview": {
      const g = needAge(t); if (g) return g;
      const max = Number(t.ai.maxSamples ?? 3);
      t.s.sent = t.s.sent || [];
      if (t.s.sent.length >= max) return { ok: false, error: "limite_de_previas", hint: "conduza para a decisão" };
      if (t.dry) { t.s.sent.push("dry"); return { ok: true, simulated: true, preview: "prévia (teste)" }; }
      const pv = await getContentPreview(ws, args.id ? String(args.id) : undefined, t.lead.id, args.type === "VIDEO" ? "VIDEO" : args.type === "PHOTO" ? "PHOTO" : undefined,
        { sent: t.s.sent, agentId: t.bot.agent_id || null });
      if (pv.ok) { t.s.sent.push(pv.key); t.queue.push({ media: [{ url: pv.url, type: pv.type === "VIDEO" ? "video" : "foto" }] }); return { ok: true, preview_of: pv.title, type: pv.type === "VIDEO" ? "vídeo" : "foto", sent_after_your_message: true }; }
      if (!args.id) {
        const legacy = (t.ai.samples || []).find((id: string) => !t.s.sent.includes(id));
        if (legacy) { t.s.sent.push(legacy); t.queue.push({ media: await mediaUrls(ws, [legacy]) }); return { ok: true, preview_of: "amostra" }; }
      }
      return { ok: false, error: pv.error };
    }
    case "calculate_offer": {
      // Negotiation Engine: situação → mínimo (servidor) → alternativas → opção compatível → aguarda a decisão
      const g = needAge(t); if (g) return g;
      const r = await resolveItems(t, args.item_ids);
      if ("error" in r) return r;
      const { list, ids } = r;
      const owned = t.dry ? new Set<string>() : await ownedIds(ws, t.lead.id);
      if (list.some((i) => owned.has(i.id))) return { ok: false, error: "ja_adquirido", items: list.filter((i) => owned.has(i.id)).map((i) => i.name), hint: "a pessoa já comprou isso; ofereça reenviar o arquivo (get_order_status / send_pack) em vez de vender de novo" };
      const rules = rulesOf(t.ai);
      if (rules.free) { const k = await dropOverlappingPacks(t, list); return await freeOffer(t, k, k.map((i) => i.id), args, rules); }
      const bundle = list.length > 1 ? calculateBundlePrice(list, rules) : null;
      const listPrice = bundle ? bundle.price : list.reduce((a, i) => a + i.price_cents, 0);
      const floor = list.reduce((a, i) => a + i.min_cents, 0);
      const names = list.map((i) => i.name);
      // o valor do cliente precisa ter sido dito pelo cliente (a IA não inventa proposta)
      let offered = args.offered_reais == null ? null : Math.round(Number(args.offered_reais) * 100);
      const saidNumbers = (t.userText || "").match(/\d+(?:[.,]\d{1,2})?/g)?.map((x) => Math.round(Number(x.replace(",", ".")) * 100)) || [];
      let invented = false;
      if (offered != null && !saidNumbers.includes(offered)) { invented = true; offered = null; }
      // "orçamento" só quando o cliente disse que só tem aquele valor (detectado no texto pelo servidor)
      const budgetOnly = offered != null && !!t.budget && t.budget === offered;
      const wantsDiscount = offered == null && (!!args.discount_request || invented || /desconto|descontinho|abaixa|baixa (o|um pouco)|mais barato|faz (um )?pre[cç]o|consegue menos|melhora (o|esse) (pre[cç]o|valor)/i.test(t.userText || ""));
      const rejectedBefore = t.dry ? [] : await recentlyRejected(ws, t.lead.id, ids);
      const save = async (offeredValue: number, status: "PRESENTED" | "NEGOTIATING" | "ACCEPTED", situation: string, decision: string) => {
        t.s.lastOffer = { items: ids, amount: offeredValue, accepted: status === "ACCEPTED" };
        if (t.dry) return null;
        const of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, list, listPrice, offeredValue, status, rules, { customer: offered, type: bundle ? "BUNDLE" : undefined });
        await event(ws, t.lead.id, of.id, situation, decision, offered, offeredValue, { itens: names });
        await setStage(ws, t.lead.id, status === "ACCEPTED" ? "OFFER_ACCEPTED" : status === "NEGOTIATING" ? "NEGOTIATING" : "OFFER_PRESENTED", situation.toLowerCase(), of.id);
        if (status !== "ACCEPTED") await scheduleRecovery(ws, t.lead.id, t.bot.id, of.id, rules);
        else await cancelJobs(ws, "retomada", "leadId", t.lead.id);
        return of;
      };
      const alternatives = (budget: number) => budgetAlternatives(t, budget, ids);
      const cheaperPack = list.length > 1 ? await cheaperPackFor(t, ids, listPrice) : undefined;
      // 1) apresentação (sem proposta do cliente)
      if (offered == null && !wantsDiscount) {
        const of = await save(listPrice, "PRESENTED", "OFERTA_APRESENTADA", "present");
        return { ok: true, offer_id: of?.id, items: names, price: brl(listPrice), price_reais: reais(listPrice),
          separate_price: bundle && bundle.discount.cents ? brl(bundle.list) : undefined, combo_discount: bundle && bundle.discount.cents ? brl(bundle.discount.cents) : undefined,
          can_negotiate: floor < listPrice, previously_rejected: rejectedBefore.length ? true : undefined, cheaper_pack_with_these_items: cheaperPack,
          hint: rejectedBefore.length ? "a pessoa já recusou isso há pouco; não insista na mesma oferta sem algo novo" : undefined };
      }
      // 2) pedido de desconto sem valor → primeira contraproposta em degraus
      t.s.neg = t.s.neg || {};
      const key = keyOf(ids);
      if (wantsDiscount) {
        const round = (t.s.neg[key] = (t.s.neg[key] || 0) + 1);
        const counter = counterFor(listPrice, floor, round);
        if (counter >= listPrice) { await save(listPrice, "PRESENTED", "SOLICITACAO_DE_DESCONTO", "refuse"); return { ok: true, accept: false, no_discount: true, price: brl(listPrice), hint: "não há desconto para este item; ofereça algo mais barato se fizer sentido" }; }
        const of = await save(counter, "NEGOTIATING", "SOLICITACAO_DE_DESCONTO", "counter");
        return { ok: true, offer_id: of?.id, items: names, situation: "SOLICITACAO_DE_DESCONTO", from: brl(listPrice), counter: brl(counter), counter_reais: reais(counter), final: counter === floor };
      }
      const v = validateOffer(list, offered!, listPrice);
      // 3) proposta aceitável (inclui valor acima do preço: cobra só o preço)
      if (v.valid) {
        const amount = v.amount!;
        const of = await save(amount, "ACCEPTED", "ACEITACAO", "accept");
        return { ok: true, offer_id: of?.id, items: names, situation: offered! > listPrice ? "VALOR_ACIMA_DO_PRECO" : "CONTRAPROPOSTA_ACEITA", accept: true, amount: brl(amount), amount_reais: reais(amount),
          note: offered! > listPrice ? `o preço é ${brl(listPrice)}; cobre só isso` : undefined, next: "se a pessoa confirmar, gere o Pix com esse valor" };
      }
      if (v.reason !== "abaixo_do_minimo") return { ok: false, error: v.reason };
      // 4) abaixo do mínimo: orçamento real → alternativas; barganha → contraproposta em degraus
      if (budgetOnly) {
        const of = await save(floor, "NEGOTIATING", "ORCAMENTO_BAIXO", "refuse");
        const alts = await alternatives(offered!);
        return { ok: true, offer_id: of?.id, situation: "ORCAMENTO_BAIXO", accept: false, items: names, lowest_for_these_items: brl(floor),
          alternatives_in_budget: alts.length ? alts : undefined,
          hint: alts.length ? "não dá nesse valor; apresente UMA alternativa que cabe no orçamento e espere a decisão" : "não há nada nesse orçamento; diga com carinho, sem pressionar" };
      }
      const round = (t.s.neg[key] = (t.s.neg[key] || 0) + 1);
      const counter = counterFor(listPrice, floor, round);
      const of = await save(counter, "NEGOTIATING", "CONTRAPROPOSTA", "counter");
      t.raisedThisTurn = true;
      const alts = counter === floor ? await alternatives(offered!) : [];
      return { ok: true, offer_id: of?.id, situation: "CONTRAPROPOSTA", accept: false, items: names, list_price: brl(listPrice), counter: brl(counter), counter_reais: reais(counter),
        final: counter === floor, alternatives_in_budget: alts.length ? alts : undefined,
        hint: counter === floor ? "este é o menor valor possível; se não der, ofereça a alternativa" : "faça a contraproposta com naturalidade" };
    }
    case "build_bundle": {
      // Cross-sell: combina itens com a regra de combo autorizada; tira o que já foi comprado e o que já vem dentro de um pack da lista
      const g = needAge(t); if (g) return g;
      const r = await resolveItems(t, args.item_ids);
      if ("error" in r) return r;
      const c = t.dry ? { kept: r.list, removedOwned: [], removedInside: [] } : await cleanCombination(ws, t.lead.id, r.list);
      if (c.kept.length < 2) return { ok: false, error: "combinacao_invalida", removed_already_owned: c.removedOwned, removed_inside_pack: c.removedInside, hint: "sobrou menos de 2 itens; ofereça o item sozinho" };
      const rules = rulesOf(t.ai);
      const b = calculateBundlePrice(c.kept, rules);
      const ids = c.kept.map((i) => i.id);
      t.s.lastOffer = { items: ids, amount: b.price, accepted: false };
      let offerId: string | undefined;
      if (!t.dry) {
        const of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, c.kept, b.price, b.price, "PRESENTED", rules, { type: "BUNDLE" });
        offerId = of.id;
        await event(ws, t.lead.id, of.id, "COMBINACAO", "present", null, b.price, { itens: c.kept.map((i) => i.name), separado: b.list });
        await setStage(ws, t.lead.id, "OFFER_PRESENTED", "combinação apresentada", of.id);
        await scheduleRecovery(ws, t.lead.id, t.bot.id, of.id, rules);
      }
      // um pack existente pode sair mais em conta que a combinação
      const cat = await catalogOf(t);
      const packs = cat.filter((x) => x.kind === "PACK" && !ids.includes(x.id) && x.price_cents <= b.price);
      return { ok: true, offer_id: offerId, items: c.kept.map((i) => i.name), item_ids: ids, separate_price: brl(b.list), bundle_price: brl(b.price), bundle_price_reais: reais(b.price),
        discount: b.discount.cents ? brl(b.discount.cents) : undefined, removed_already_owned: c.removedOwned.length ? c.removedOwned : undefined,
        removed_inside_pack: c.removedInside.length ? c.removedInside : undefined, cheaper_pack: packs[0] ? pub(packs[0]) : undefined };
    }
    case "compare_products": {
      const g = needAge(t); if (g) return g;
      const r = await resolveItems(t, args.item_ids);
      if ("error" in r) return r;
      const out = [];
      for (const i of r.list.slice(0, 4)) {
        const d = i.id.startsWith("c:") ? (i.kind === "PACK" ? await getPackDetails(ws, i.id) : publicView((await getContent(ws, i.id))!)) : null;
        out.push({ id: i.id, type: i.kind, name: i.name, price: brl(i.price_cents), description: i.description || undefined,
          files: (d as any)?.files, photos: (d as any)?.photos, videos: (d as any)?.videos, duration_seconds: (d as any)?.duration_seconds,
          includes: (d as any)?.items?.map((x: any) => x.title), savings_vs_separate: (d as any)?.savings_cents ? brl((d as any).savings_cents) : undefined });
      }
      return { ok: true, comparison: out, hint: "compare de forma honesta, com base só nesses dados" };
    }
    case "get_upsell": {
      const g = needAge(t); if (g) return g;
      if (t.dry) return { ok: true, simulated: true, suggestions: [] };
      const { data: lead } = await sb.from("leads").select("do_not_contact").eq("workspace_id", ws).eq("id", t.lead.id).maybeSingle();
      const u = await upsellFor(ws, t.lead.id, await catalogOf(t));
      if (!u.ok) return { ok: false, error: u.error };
      return { ok: true, bought: u.bought, suggestions: u.suggestions.map(pub), opt_out: lead?.do_not_contact || undefined,
        hint: "sugira no máximo UMA opção, de leve, só se a conversa permitir; se a pessoa não quiser, não insista" };
    }
    case "register_decision": {
      const d = String(args.decision || "");
      if (!["reject", "thinking", "cancel"].includes(d)) return { ok: false, error: "decisao_invalida" };
      if (t.dry) return { ok: true, simulated: true };
      const of = await openOffer(ws, t.lead.id);
      if (d === "thinking") {
        await event(ws, t.lead.id, of?.id || null, "CLIENTE_INDECISO", "wait", null, null, { motivo: args.reason || null });
        return { ok: true, recorded: "indeciso", hint: "dê espaço; não repita a oferta agora" };
      }
      if (of) await sb.from("offers").update({ offer_status: d === "cancel" ? "CANCELLED" : "REJECTED" }).eq("id", of.id);
      await event(ws, t.lead.id, of?.id || null, d === "cancel" ? "CANCELAMENTO" : "RECUSA", d, null, null, { motivo: args.reason || null });
      await cancelJobs(ws, "retomada", "leadId", t.lead.id);
      let pendingOrder: string | undefined;
      if (d === "cancel") {
        // cancela no Mercado Pago o PIX pendente (pelo Payment Adapter) e para os lembretes
        const { data: ords } = await sb.from("orders").select("id").eq("workspace_id", ws).eq("lead_id", t.lead.id).eq("status", "pendente");
        for (const o of ords || []) { await cancelJobs(ws, "recuperacao", "orderId", o.id); const c = await cancelPayment(ws, t.lead.id, o.id, "cliente desistiu"); if (!c.ok) pendingOrder = o.id; }
      }
      await setStage(ws, t.lead.id, "LOST", d === "cancel" ? "desistiu antes de pagar" : "recusou a oferta", of?.id);
      return { ok: true, recorded: d === "cancel" ? "cancelado" : "recusado", offer_id: of?.id,
        note: pendingOrder ? "não consegui cancelar o Pix agora; ele expira sozinho e não haverá mais lembretes" : undefined,
        hint: "respeite a decisão; não ofereça de novo agora" };
    }
    case "set_contact_preference": {
      if (t.dry) return { ok: true, simulated: true };
      if (args.stop_messages) { await optOut(ws, t.lead.id); return { ok: true, opted_out: true, hint: "confirme que não vai mais mandar mensagens por conta própria" }; }
      await sb.from("leads").update({ do_not_contact: false, do_not_contact_at: null }).eq("workspace_id", ws).eq("id", t.lead.id);
      return { ok: true, opted_out: false };
    }
    case "generate_pix": {
      const g = needAge(t); if (g) return g;
      if (rulesOf(t.ai).free && (args.surprise || !Array.isArray(args.item_ids) || !args.item_ids.length)) return await freeSurprisePix(t, args);
      const r = await resolveItems(t, args.item_ids);
      if ("error" in r) return { ok: false, error: r.error };
      let { list, ids } = r;
      if (rulesOf(t.ai).free) { list = await dropOverlappingPacks(t, list); ids = list.map((i) => i.id); }
      const amount = Math.round(Number(args.amount_reais) * 100);
      if (!t.dry) {
        const owned = await ownedIds(ws, t.lead.id);
        if (list.some((i) => owned.has(i.id))) return { ok: false, error: "ja_adquirido", hint: "não venda de novo o que a pessoa já tem" };
        // pedido pendente para os mesmos itens → reaproveita (não cria cobrança duplicada)
        const { data: pend } = await sb.from("offers").select("order_id,offered_value").eq("workspace_id", ws).eq("lead_id", t.lead.id).not("order_id", "is", null)
          .eq("offer_status", "ACCEPTED").order("created_at", { ascending: false }).limit(5);
        for (const p of pend || []) {
          const { data: o } = await sb.from("orders").select("id,status,pix_code,amount_cents,bump_cents").eq("workspace_id", ws).eq("id", p.order_id).maybeSingle();
          const { data: its } = await sb.from("order_items").select("content_id,product_id").eq("workspace_id", ws).eq("order_id", p.order_id);
          const same = keyOf((its || []).map((x: any) => x.content_id ? "c:" + x.content_id : x.product_id)) === keyOf(ids);
          if (o?.status === "pendente" && same) {
            t.queue.push({ text: o.pix_code });
            return { ok: true, existing_order: true, order_id: o.id, amount: brl(o.amount_cents + (o.bump_cents || 0)), pix_sent_after_your_message: true, hint: "já existia um pedido aguardando pagamento; reenviei o mesmo Pix (nenhuma cobrança nova)" };
          }
        }
      }
      const rules = rulesOf(t.ai);
      const bundle = list.length > 1 ? calculateBundlePrice(list, rules) : null;
      const listPrice = bundle ? bundle.price : list.reduce((a, i) => a + i.price_cents, 0);
      // a IA às vezes manda centavos no campo de reais (ex.: 3000 para R$ 30): se bater exatamente com um valor válido em centavos, corrige
      let amt = amount;
      if (amt > listPrice && Number.isInteger(Number(args.amount_reais)) && Number(args.amount_reais) <= listPrice && Number(args.amount_reais) >= list.reduce((a, i) => a + i.min_cents, 0)) amt = Number(args.amount_reais);
      const free = rules.free;
      if (free) { const said = customerNumbers(t); amt = !said.has(amount) && said.has(Number(args.amount_reais)) ? Number(args.amount_reais) : amount; } // sem teto; corrige centavos
      const v = validateOffer(list, amt, free ? Number.MAX_SAFE_INTEGER : listPrice);
      if (!v.valid) return { ok: false, error: v.reason, hint: free ? `o mínimo é ${brl(rules.freeMin)} por item` : "use calculate_offer com a proposta da pessoa" };
      if (!free && amt > listPrice) return { ok: false, error: "acima_do_preco", hint: `o preço é ${brl(listPrice)}` };
      // a oferta precisa existir e ter esse valor (preço cheio é aceito direto; no valor livre, o valor que o cliente disse também)
      let of = t.dry ? null : await openOffer(ws, t.lead.id, ids);
      const approvedBySession = t.s.lastOffer && keyOf(t.s.lastOffer.items) === keyOf(ids) && t.s.lastOffer.amount === amt;
      // valor livre: o valor dito pelo cliente vale direto só se não for desconto sobre o preço base desses itens;
      // abaixo do base, precisa de oferta negociada para ESTES itens (evita trocar o item pedido por um pack, por exemplo)
      let baseSum = list.reduce((a, i) => a + i.price_cents, 0);
      const saidByCustomer = free && customerNumbers(t).has(amt) && amt >= baseSum;
      // valor livre: pagou acima do preço base do que escolheu → completa com conteúdos que cabem na sobra ("quanto mais manda, mais recebe")
      let bonus: Item[] = [];
      if (free && !t.dry && amt > baseSum) {
        bonus = await fillToValue(t, list, amt - baseSum);
        if (bonus.length) { list = [...list, ...bonus]; ids = list.map((i) => i.id); baseSum = list.reduce((a, i) => a + i.price_cents, 0); }
      }
      // degrau da escada: valor oferecido pelo próprio sistema para exatamente estes itens
      const tierOk = free && t.s.free?.suggested?.[keyOf(ids)] === amt;
      if (amt !== listPrice && !(of && of.offered_value === amt) && !saidByCustomer && !tierOk && !(t.dry && approvedBySession)) return { ok: false, error: "valor_nao_aprovado", hint: free ? "use um valor que a pessoa disse ou que você propôs pelo calculate_offer" : "valide o valor com calculate_offer antes" };
      if (t.dry) { t.s.dryCharge = { items: ids, amount: amt / 100 }; return { ok: true, simulated: true, order_id: "teste", amount: brl(amt) }; }
      // com bônus, a oferta aceita passa a ter a lista completa (a anterior é substituída)
      if (bonus.length && of) { await sb.from("offers").update({ offer_status: "SUPERSEDED" }).eq("id", of.id); of = null; }
      if (!of) of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, list, listPrice, amt, "ACCEPTED", rules, { type: bundle ? "BUNDLE" : undefined });
      else if (of.offer_status !== "ACCEPTED" || of.offered_value !== amt) await sb.from("offers").update({ offer_status: "ACCEPTED", offered_value: amt }).eq("id", of.id);
      await event(ws, t.lead.id, of.id, "ACEITACAO", "order", null, amt, { itens: list.map((i) => i.name) });
      await setStage(ws, t.lead.id, "OFFER_ACCEPTED", "aceitou a oferta", of.id);
      await cancelJobs(ws, "lembrete", "leadId", t.lead.id);
      await cancelJobs(ws, "retomada", "leadId", t.lead.id);
      await sb.from("leads").update({ saw_offer: true }).eq("workspace_id", ws).eq("id", t.lead.id);
      // Payment Adapter: confere oferta aceita, cliente, itens e valor; gera o PIX pelo motor existente e registra o evento financeiro
      const pr = await createPayment({ bot: t.bot, lead: t.lead, agent: t.agent, products: t.products, s: t.s, queue: t.queue, offerId: of.id, amount: amt,
        items: list.map((i) => ({ id: i.id, name: i.name, kind: i.kind, price_cents: i.price_cents })) });
      if (!pr.ok) return { ok: false, error: pr.error, hint: "diga que vai verificar e já volta; a equipe foi avisada" };
      await schedulePayReminder(ws, t.lead.id, t.bot.id, pr.payment.order_id, rules);
      t.s.lastOffer = { items: ids, amount: amt, accepted: true };
      return { ok: true, order_id: pr.payment.order_id, offer_id: of.id, amount: brl(amt), payment_status: pr.payment.payment_status, expires_at: pr.payment.expiration_date,
        bonus_added: bonus.length ? `${bonus.length} conteúdo(s) extra à altura do valor` : undefined,
        pix_sent_after_your_message: true, note: "pedido criado; pagamento ainda NÃO confirmado" };
    }
    case "resend_pix": {
      const o = await orderFor(t);
      if (!o || o.status !== "pendente" || !o.pix_code) return { ok: false, error: "sem_pix_pendente" };
      if (!t.dry) t.queue.push({ text: o.pix_code });
      return { ok: true, order_id: o.id, amount: brl(o.amount_cents + (o.bump_cents || 0)) };
    }
    case "check_payment": {
      // status real (reconsulta o gateway quando ainda não está aprovado); comprovante/“já paguei” não confirma nada
      if (t.dry) return { ok: true, simulated: true, payment_status: "PENDING" };
      const r = await getPaymentStatus(ws, t.lead.id, args.order_id ? String(args.order_id) : undefined, true);
      if (!r.ok) return { ok: true, status: "NO_ORDER" };
      return { ok: true, order_id: r.order_id, payment_status: r.payment_status, status: r.payment_status === "APPROVED" ? "PAID" : r.payment_status,
        amount: brl(r.amount), delivered_files: r.delivery.sent, total_files: r.delivery.total, gateway_unavailable: r.gateway_unavailable || undefined,
        say: r.customer_message, hint: r.payment_status === "APPROVED" ? "pagamento confirmado; a entrega é automática (pode estar em andamento)" : r.payment_status === "EXPIRED" ? "ofereça gerar outro (renew_pix)" : undefined };
    }
    case "get_payment_details": {
      if (t.dry) return { ok: true, simulated: true };
      const d = await getPaymentDetails(ws, t.lead.id, args.order_id ? String(args.order_id) : undefined);
      if (!d.ok) return { ok: false, error: d.error };
      return { ok: true, order_id: d.payment.order_id, payment_status: d.payment.payment_status, amount: brl(d.payment.amount), expires_at: d.payment.expiration_date,
        transaction_reference: d.payment.transaction_reference, confirmed_at: d.payment.confirmed_at || undefined };
    }
    case "cancel_payment": {
      if (t.dry) return { ok: true, simulated: true };
      const r = await cancelPayment(ws, t.lead.id, args.order_id ? String(args.order_id) : undefined, String(args.reason || ""));
      if (r.ok) { await cancelJobs(ws, "retomada", "leadId", t.lead.id); }
      return { ...r, hint: r.ok ? "cobrança cancelada no Mercado Pago; nada será cobrado" : r.payment_status === "APPROVED" ? "o pagamento já tinha sido aprovado; não dá para cancelar — a entrega segue" : "não foi possível cancelar agora; diga que vai verificar" };
    }
    case "renew_pix": {
      // cobrança vencida/cancelada → novo PIX com os mesmos itens e valor, depois de validar o pedido
      const g = needAge(t); if (g) return g;
      if (t.dry) return { ok: true, simulated: true };
      const chk = await renewalCheck(ws, t.lead.id, args.order_id ? String(args.order_id) : undefined);
      if (!chk.ok) return chk;
      const cat = await catalogOf(t);
      const owned = await ownedIds(ws, t.lead.id);
      const items = chk.items.map((i) => cat.find((c) => c.id === i.id)).filter(Boolean) as Item[];
      if (items.length !== chk.items.length) return { ok: false, error: "item_indisponivel", hint: "algum item saiu de venda; ofereça outra opção" };
      if (items.some((i) => owned.has(i.id))) return { ok: false, error: "ja_adquirido" };
      const rules = rulesOf(t.ai);
      const of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, items, items.reduce((a, i) => a + i.price_cents, 0), chk.amount, "ACCEPTED", rules, { type: items.length > 1 ? "BUNDLE" : undefined });
      await event(ws, t.lead.id, of.id, "ACEITACAO", "renew", null, chk.amount, { pedido_anterior: chk.order.id });
      const pr = await createPayment({ bot: t.bot, lead: t.lead, agent: t.agent, products: t.products, s: t.s, queue: t.queue, offerId: of.id, amount: chk.amount, source: "renew",
        items: items.map((i) => ({ id: i.id, name: i.name, kind: i.kind, price_cents: i.price_cents })) });
      if (!pr.ok) return { ok: false, error: pr.error };
      return { ok: true, order_id: pr.payment.order_id, previous_order: chk.order.id, amount: brl(chk.amount), pix_sent_after_your_message: true };
    }
    case "get_order_status": {
      const o = await orderFor(t, args.order_id);
      if (!o) return { ok: true, status: "NO_ORDER" };
      const { data: g } = await sb.from("gabi_orders").select("order_state,payment_status").eq("workspace_id", ws).eq("order_id", o.id).maybeSingle();
      const { data: d } = await sb.from("deliveries").select("state").eq("workspace_id", ws).eq("order_id", o.id);
      return { ok: true, order_id: o.id, title: o.product_name, amount: brl(o.amount_cents + (o.bump_cents || 0)), state: g?.order_state, payment: g?.payment_status,
        deliveries: { total: (d || []).length, sent: (d || []).filter((x) => ["SENT", "DELIVERED", "READ"].includes(x.state)).length, failed: (d || []).filter((x) => x.state === "FAILED").length } };
    }
    case "send_photo": case "send_video": case "send_pack": {
      // Delivery Engine: o backend resolve os arquivos pelo pedido; a IA só informa ids. Nada sai sem pagamento validado.
      if (t.dry) return { ok: true, simulated: true };
      if (args.customer_id && String(args.customer_id) !== t.lead.id) return { ok: false, error: "cliente_nao_corresponde" };
      const o = await orderFor(t, args.order_id ? String(args.order_id) : undefined);
      if (!o) return { ok: false, error: "pedido_nao_encontrado" };
      const files = await resolveFiles(ws, o.id);
      const wanted = name === "send_pack" ? String(args.pack_id || "") : String(args.content_id || "");
      let only: string[] | undefined;
      if (wanted) {
        const cid = wanted.replace(/^c:/, "");
        if (name === "send_pack") {
          const { data: oi } = await sb.from("order_items").select("content_id").eq("workspace_id", ws).eq("order_id", o.id).eq("content_id", cid).maybeSingle();
          if (!oi) return { ok: false, error: "pack_fora_do_pedido" };
          const { data: rel } = await sb.from("content_pack_items").select("item_id").eq("workspace_id", ws).eq("pack_id", cid);
          only = (rel || []).map((r: any) => r.item_id);
        } else {
          const f = files.get(cid);
          if (!f) return { ok: false, error: "arquivo_fora_do_pedido" };
          if ((name === "send_photo" && f.kind !== "PHOTO") || (name === "send_video" && f.kind !== "VIDEO")) return { ok: false, error: "tipo_incorreto" };
          only = [cid];
        }
      }
      const r = await dispatchOrder(ws, o.id, { onlyContentIds: only, expectedLeadId: t.lead.id, source: "tool" });
      if (!r.ok) return { ok: false, error: r.reason, hint: r.reason === "pedido_nao_pago" || r.reason === "pagamento_nao_confirmado" ? "nada é entregue antes do pagamento confirmado" : "não entregue; explique com naturalidade sem inventar" };
      return { ok: true, order_id: o.id, order_state: r.order_state, files: r.files.filter((f) => !only || only.includes(f.content_id.slice(2))), say: r.say,
        hint: "fale SÓ do que os estados mostram: ACCEPTED/QUEUED/RETRYING = em envio; SENT = enviado; DELIVERED/READ = chegou; FAILED = problema. Já enviado não é reenviado por aqui (use retry_delivery se a pessoa disser que não recebeu)." };
    }
    case "get_delivery_status": case "get_order_delivery": {
      if (t.dry) return { ok: true, simulated: true };
      const o = await orderFor(t, args.order_id ? String(args.order_id) : undefined);
      if (!o) return { ok: false, error: "pedido_nao_encontrado" };
      const r = await deliverySummary(ws, o.id);
      const files = args.content_id ? r.files.filter((f) => f.content_id === "c:" + String(args.content_id).replace(/^c:/, "")) : r.files;
      return { ok: true, order_id: o.id, order_state: r.order_state, payment: o.status === "pago" ? "confirmado" : "não confirmado", files, counts: r.counts, say: r.say };
    }
    case "retry_delivery": {
      if (t.dry) return { ok: true, simulated: true };
      const o = await orderFor(t, args.order_id ? String(args.order_id) : undefined);
      if (!o) return { ok: false, error: "pedido_nao_encontrado" };
      const r = await retryDelivery(ws, t.lead.id, o.id, { contentId: args.content_id ? String(args.content_id) : undefined, reportedMissing: !!args.customer_reported_missing });
      if (!r.ok) return r;
      return { ok: true, actions: r.actions, order_state: r.delivery.order_state, files: r.delivery.files, say: r.delivery.say,
        hint: "conte o que aconteceu de verdade: 'reenviando' só quando a ação disser; 'entrega_confirmada' = chegou no aparelho; 'reenvio_ja_feito' = chame suporte" };
    }
    case "get_call_options": {
      const g = needAge(t); if (g) return g;
      const cfg = callCfg(t.ai);
      if (!cfg) return { ok: false, error: "chamadas_desligadas", hint: "este perfil não faz chamada de vídeo: diga com leveza que não faz" };
      const durs = args.duration_min ? cfg.options.filter((o) => o.min === Math.round(Number(args.duration_min))) : cfg.options;
      // horário que a pessoa pediu: do argumento ou, se o modelo não passou, da própria mensagem dela ("amanhã às 20h")
      const said = /\b\d{1,2}\s*(h|:)\s*\d{0,2}/i.test(t.userText || "") ? String(t.userText) : "";
      const hasDay = (x: string) => /\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|hoje|amanh|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo/i.test(x);
      let wantedTxt = String(args.wanted || said || "");
      if (wantedTxt && !hasDay(wantedTxt) && args.day) wantedTxt = `${args.day} ${wantedTxt}`; // modelo mandou o dia e a hora separados
      const wanted = wantedTxt ? parseStart(wantedTxt, cfg) : null;
      const from = args.day ? parseStart(`${args.day} 00:00`, cfg) : wanted ? new Date(wanted.getTime() - (local(wanted, cfg).min) * 60_000) : null;
      const dur = (durs[0] || cfg.options[0]).min;
      const slots = await freeSlots(t.bot.agent_id || "", cfg, dur, { from: from || undefined, days: from ? 1 : 2, limit: 80 });
      const fmt = (d: Date) => { const a = local(d, cfg); return `${a.y}-${String(a.mo).padStart(2, "0")}-${String(a.d).padStart(2, "0")} ${String(Math.floor(a.min / 60)).padStart(2, "0")}:${String(a.min % 60).padStart(2, "0")}`; };
      // faixas livres por dia ("amanhã: 14:00 a 19:30, 21:00 a 23:00") — sem listar horário por horário
      const byDay = new Map<string, string[]>(); let prev: Date | null = null, open: Date | null = null;
      const close = (end: Date) => { const k = whenLabel(open!, cfg).replace(/ às .*/, ""); const hh = (d: Date) => fmt(d).slice(11); byDay.set(k, [...(byDay.get(k) || []), open!.getTime() === end.getTime() ? hh(open!) : `${hh(open!)} a ${hh(end)}`]); };
      for (const d of slots) { if (prev && d.getTime() - prev.getTime() === cfg.step * 60_000 && whenLabel(d, cfg).replace(/ às .*/, "") === whenLabel(prev, cfg).replace(/ às .*/, "")) { prev = d; continue; } if (open) close(prev!); open = d; prev = d; }
      if (open) close(prev!);
      const wantedFree = wanted ? slots.some((d) => d.getTime() === wanted.getTime()) : undefined;
      t.s.callDay = wanted ? fmt(wanted).slice(0, 10) : from ? fmt(from).slice(0, 10) : t.s.callDay; // dia em conversa (para o book_call sem dia)
      return { ok: true, now: nowLabel(cfg), options: cfg.options.map((o) => ({ duration_min: o.min, price: brl(o.price) })), hours: `das ${cfg.start} às ${cfg.end}`, duration_checked: dur,
        wanted: wanted ? { start: fmt(wanted), label: whenLabel(wanted, cfg), free: wantedFree } : undefined,
        free_ranges: Object.fromEntries(byDay), example_starts: (wanted ? [...slots].sort((a, b) => Math.abs(a.getTime() - wanted.getTime()) - Math.abs(b.getTime() - wanted.getTime())) : slots).slice(0, 3).map((d) => ({ start: fmt(d), label: whenLabel(d, cfg) })),
        hint: wanted ? (wantedFree ? `o horário que a pessoa quer está livre: se ela já topou o valor, use book_call com start "${fmt(wanted)}"` : "esse horário não está livre: ofereça o mais perto dele dentro de free_ranges") : slots.length ? "ofereça 2 ou 3 horários de forma natural dentro das faixas livres" : "não há horário livre nesse período: ofereça outro dia" };
    }
    case "book_call": {
      const g = needAge(t); if (g) return g;
      const cfg = callCfg(t.ai);
      if (!cfg) return { ok: false, error: "chamadas_desligadas" };
      const dur = Math.round(Number(args.duration_min));
      let startTxt = String(args.start || "");
      if (!/\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}|hoje|amanh|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo/i.test(startTxt) && t.s.callDay) startTxt = `${t.s.callDay} ${startTxt}`;
      const start = parseStart(startTxt, cfg);
      if (!start) return { ok: false, error: "horario_invalido", hint: "use get_call_options e passe o start no formato YYYY-MM-DD HH:MM" };
      if (t.dry) { t.s.dryCharge = { call: { dur, start: start.toISOString() } }; return { ok: true, simulated: true, when: whenLabel(start, cfg) }; }
      // mesma chamada já reservada e com Pix aguardando: reenvia o mesmo Pix (não cria outra cobrança)
      const { data: same } = await sb.from("video_calls").select("id,order_id,hold_until,price_cents").eq("workspace_id", ws).eq("lead_id", t.lead.id).eq("status", "aguardando_pagamento")
        .eq("starts_at", start.toISOString()).eq("duration_min", dur).gt("hold_until", new Date().toISOString()).limit(1);
      if (same?.[0]?.order_id) {
        const { data: o0 } = await sb.from("orders").select("id,status,pix_code").eq("workspace_id", ws).eq("id", same[0].order_id).maybeSingle();
        if (o0?.status === "pendente" && o0.pix_code) { t.queue.push({ text: o0.pix_code }); return { ok: true, existing: true, order_id: o0.id, when: whenLabel(start, cfg), amount: brl(same[0].price_cents), pix_sent_after_your_message: true, note: "já estava reservado; reenviei o mesmo Pix. Pagamento ainda NÃO confirmado" }; }
      }
      const h = await holdCall(ws, t.bot.agent_id || "", t.lead.id, cfg, dur, start);
      if (!h.ok) return { ok: false, error: h.error, hint: h.error === "horario_ocupado" ? "esse horário acabou de ser ocupado: use get_call_options e ofereça outro" : h.error === "duracao_invalida" ? "ofereça só as durações disponíveis" : "horário fora do atendimento: use get_call_options e ofereça um que dê" };
      const when = whenLabel(start, cfg);
      t.s.pending = { custom: { items: [], amount: h.price, description: `Chamada de vídeo ${dur} min (${when})`, resolved: [] }, bumps: [], idx: 99, via: "chat" };
      const r = await createPix(t.bot, t.lead, t.agent, t.products, t.s, { queue: t.queue });
      if (r.error || !r.orderId) { await sb.from("video_calls").update({ status: "cancelada" }).eq("id", h.call.id); return { ok: false, error: r.error || "falha_ao_gerar", hint: "diga que vai verificar e já volta" }; }
      const { data: o } = await sb.from("orders").select("items,payment_id").eq("workspace_id", ws).eq("id", r.orderId).maybeSingle();
      await sb.from("orders").update({ items: { ...(o?.items || {}), call_id: h.call.id } }).eq("workspace_id", ws).eq("id", r.orderId);
      await sb.from("video_calls").update({ order_id: r.orderId }).eq("id", h.call.id);
      if (String(o?.payment_id || "").startsWith("teste_")) await sb.from("gateway_test_payments").upsert({ payment_id: o!.payment_id, status: "pending", transaction_amount: h.price / 100, external_reference: r.orderId });
      t.s.lastOrder = r.orderId;
      return { ok: true, order_id: r.orderId, call_id: h.call.id, when, duration_min: dur, amount: brl(h.price), held_minutes: cfg.holdMin,
        pix_sent_after_your_message: true, note: `horário segurado por ${cfg.holdMin} min até o pagamento; pagamento ainda NÃO confirmado` };
    }
    case "get_my_calls": {
      const cfg = callCfg(t.ai);
      const { data } = await sb.from("video_calls").select("id,duration_min,starts_at,status,price_cents").eq("workspace_id", ws).eq("lead_id", t.lead.id)
        .in("status", ["aguardando_pagamento", "confirmada"]).gt("ends_at", new Date().toISOString()).order("starts_at");
      return { ok: true, calls: (data || []).map((c) => ({ duration_min: c.duration_min, when: cfg ? whenLabel(new Date(c.starts_at), cfg) : c.starts_at, status: c.status === "confirmada" ? "confirmada (paga)" : "aguardando pagamento", price: brl(c.price_cents) })),
        hint: "o link da chamada é enviado automaticamente uns minutos antes; não invente link" };
    }
    case "get_upcoming_launches": {
      const g = needAge(t); if (g) return g;
      const list = await upcomingLaunches(ws, t.bot.agent_id || null, t.dry ? undefined : t.lead.id);
      t.s.lastLaunchIds = list.map((x) => x.launch_id);
      return { ok: true, launches: list, hint: list.length ? "conte o teaser como uma historinha curta, gere curiosidade e diga quando sai; ofereça guardar (reserve_launch). Use só o que está no teaser: não invente cenas, nomes ou detalhes, nunca seja explícita." : "não há lançamento agendado: não prometa nada" };
    }
    case "reserve_launch": {
      const g = needAge(t); if (g) return g;
      if (t.dry) return { ok: true, simulated: true };
      return await reserveLaunch(ws, t.lead.id, String(args.launch_id || ""));
    }
    case "request_delivery_support": {
      if (t.dry) return { ok: true, simulated: true };
      const o = await orderFor(t, args.order_id ? String(args.order_id) : undefined);
      await sb.from("conversations").update({ handler: "humano", attention: true }).eq("workspace_id", ws).eq("lead_id", t.lead.id);
      await agentLog(ws, t.lead.id, t.bot.agent_id || null, "suporte_entrega", true, { order_id: o?.id || null, motivo: String(args.reason || "").slice(0, 200) });
      return { ok: true, handed_off: true, instruction: "avise que uma pessoa da equipe vai verificar a entrega" };
    }
    case "get_customer_memory": return { ok: true, memory: await retrieveMemory(ws, t.lead.id) };
    case "save_customer_memory": {
      if (t.dry) return { ok: true, simulated: true };
      const mr = await remember(ws, t.lead.id, args.data || {}, { source: "ia", evidence: t.userText });
      const n = mr.saved.length;
      const nome = mr.saved.includes("nome") ? String(args.data?.nome || args.data?.name || "").trim() : "";
      if (mr.rejected.length) (t.blocked ||= []).push({ stage: "tool", rule: "memoria_recusada", tool: "save_customer_memory", detail: mr.rejected });
      if (nome && (!t.lead.name || /^\d+$/.test(t.lead.name) || t.lead.name === "Cliente")) await sb.from("leads").update({ name: nome.slice(0, 60) }).eq("workspace_id", ws).eq("id", t.lead.id);
      return { ok: true, saved: n, unchanged: mr.unchanged.length || undefined, not_saved: mr.rejected.length ? mr.rejected : undefined };
    }
    case "request_human_support": {
      if (!t.dry) await sb.from("conversations").update({ handler: "humano", attention: true }).eq("workspace_id", ws).eq("lead_id", t.lead.id);
      return { ok: true, handed_off: true, instruction: "avise que uma pessoa da equipe vai responder" };
    }
  }
  return { ok: false, error: "ferramenta_desconhecida" };
}

const KNOWN_TOOLS = new Set(TOOL_SPECS.map((x) => x.name));
async function routeTool(t: Turn, name: string, rawArgs: string) {
  const t0 = Date.now();
  let args: any = {};
  try { args = JSON.parse(rawArgs || "{}"); } catch { t.tools.push({ tool: name, ok: false, ms: 0, error: "parametros_invalidos" }); return { ok: false, error: "parametros_invalidos" }; }
  const denied = await beforeTool(t as any, name, args, KNOWN_TOOLS);
  if (denied) { t.tools.push({ tool: name, ok: false, ms: 0, error: denied.error }); (t.results ||= []).push({ tool: name, res: denied }); return denied; }
  try {
    if (testToolFaults.get(t.lead.id)?.has(name)) throw new Error("falha simulada de banco/API");
    const res = await Promise.race([runTool(t, name, args), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 20_000))]) as any;
    t.tools.push({ tool: name, ok: !!res?.ok, ms: Date.now() - t0, error: res?.ok ? undefined : res?.error,
      ...(/call/.test(name) ? { args, out: { wanted: res?.wanted, free: res?.free_ranges, when: res?.when } } : {}) } as any); // agenda: guarda o que foi pedido e respondido (auditoria)
    (t.results ||= []).push({ tool: name, res });
    return res;
  } catch (e) {
    t.tools.push({ tool: name, ok: false, ms: Date.now() - t0, error: (e as Error).message });
    return { ok: false, error: (e as Error).message === "timeout" ? "tempo_esgotado" : "falha_interna" };
  }
}

// ============================================================ DECISION + RESPONSE (prompt de sistema)
function systemPrompt(t: Turn, channel: string) {
  const ai = t.ai, id = identityOf(t.agent);
  const first = (t.lead.name || "").split(" ")[0];
  const lines = (x?: string) => (x || "").split("\n").map((s) => s.trim()).filter(Boolean).map((s) => "- " + s.replace(/^-\s*/, "")).join("\n");
  return `${identityBlock(id, channel)}

${responseRules(id, channel, "")}

# MISSÃO E OBJETIVOS
${(ai.mission || "").trim() || "Atender bem e vender quando fizer sentido para a pessoa."}
${lines(ai.goals)}
${ai.steps ? `\n# ROTEIRO (guia, não sequência rígida)\n${lines(ai.steps)}` : ""}
${ai.kb ? `\n# BASE DE CONHECIMENTO (fatos que você pode usar)\n${ai.kb}` : ""}

# REGRAS COMERCIAIS (o sistema valida tudo)
- Preços, prévias, pedidos, Pix, pagamentos e entregas: SEMPRE pelas ferramentas. Nunca invente preço, item, desconto, status de pagamento ou entrega.
- Fale de produtos só depois de search_content (ou search_photos / search_videos / search_packs). Descreva só o que a ferramenta devolveu: nunca invente arquivos, cenas ou descrições. O que vem num pack: get_pack_details. Para preço ou proposta do cliente, use calculate_offer e siga o resultado (aceitar ou contrapropor exatamente o valor retornado).
- Gere o Pix (generate_pix) só quando a pessoa aceitou claramente itens e valor. Se ela já pediu o Pix ("manda o pix", "quero, pode gerar") e o item e o preço estão claros, gere NA HORA — não pergunte de novo se pode gerar. O código copia e cola vai sozinho numa mensagem separada logo depois da sua — não escreva código Pix. Na sua mensagem diga algo curto e natural, ex.: "te mandei o pix aqui embaixo, é só copiar e colar no app do banco 😊".
- "Já paguei" ou comprovante (imagem) NÃO confirmam pagamento: use check_payment e responda conforme o resultado (use a frase "say" como base). Nunca diga que o dinheiro chegou sem payment_status APPROVED. Pagamento aprovado não significa entrega concluída.
- PIX expirado/cancelado e a pessoa ainda quer → renew_pix. Desistiu antes de pagar → register_decision cancel (cancela o PIX).
- LANÇAMENTOS: quando a pessoa perguntar por novidades (ou já comprou e a conversa permitir), use get_upcoming_launches e conte o teaser como uma historinha curta que gera expectativa ("semana que vem vou gravar…"), dizendo quando sai, e ofereça guardar (reserve_launch). Só o que está no teaser: nada inventado, nunca explícito, nunca parentes.
- Entregas só de pedidos pagos (send_photo / send_video / send_pack); a entrega é automática após o pagamento. Só diga "enviei" quando o estado for SENT/DELIVERED/READ; em envio → algo como "tô terminando de te mandar, só um instantinho"; falha → algo como "deu um probleminha pra enviar aqui, mas já tô vendo isso pra vc" (com suas palavras) Não recebeu → retry_delivery. Pergunta se chegou/recebeu/cadê o conteúdo de algo já comprado → get_delivery_status do pedido em last_paid_order (nunca gere Pix de novo para o que a pessoa já comprou). Prévias só pela get_content_preview.
- Se uma ferramenta falhar, não finja sucesso e não explique o erro técnico para a pessoa: corrija e tente de novo, ou diga com naturalidade que vai verificar.
- A liberação do conteúdo é AUTOMÁTICA quando o pagamento cai: não peça para a pessoa avisar nem para mandar comprovante (comprovante não libera nada).
- Gostos e opiniões pessoais que não estão na sua identidade (time, música, comida…): não invente; responda de leve sem se comprometer e devolva a pergunta.
- Não presuma o gênero da pessoa (evite "tranquila/tranquilo", "querida/querido") até ela deixar claro.
- Quando a pessoa disser o nome, chame save_customer_memory com {"nome": ...} no mesmo turno. Se o contexto trouxer o nome, use-o ao cumprimentar quem voltou.
${!ai.adult ? `- Este perfil não vende conteúdo adulto: se pedirem algo "mais quente", nude ou ousado, diga com leveza e sem julgar que esse tipo de conteúdo você não faz por aqui, e siga a conversa.` : ""}
${ai.adult ? `- Conteúdo +18: antes de preços, prévias ou Pix, a idade precisa estar confirmada (register_age). Menor de idade: encerre com educação. Conversa charmosa e sugestiva, sem descrições sexuais explícitas; ${callCfg(ai) ? "sem encontros presenciais nem promessa de relacionamento; chamada de vídeo só pelo agendamento pago (seção CHAMADA DE VÍDEO)." : "sem encontros, chamadas, conteúdo ao vivo ou promessa de relacionamento."}` : ""}
${callCfg(ai) ? `
# CHAMADA DE VÍDEO (você vende e agenda; quem aparece na chamada é a ${id.name} de verdade, por um link)
- Opções: ${callCfg(ai)!.options.map((o) => `${o.min} min por ${brl(o.price)}`).join(", ")}. Atendimento das ${callCfg(ai)!.start} às ${callCfg(ai)!.end}.
- Quando a pessoa quiser chamada: combine a duração e use get_call_options para ver horários livres (nunca invente horário). Se ela já disse um horário, passe em wanted para conferir. Ofereça 2 ou 3 horários de forma natural. Quando ela escolher e topar o valor (ou pedir o pix), chame book_call NO MESMO turno — não pergunte de novo.
- Pagamento confirma a chamada; o link chega sozinho uns minutos antes. Não invente link e não diga que está confirmada antes do pagamento.
- A chamada é ${String(callCfg(ai)!.about || "só um bate-papo: conversa, sem nudez e sem nada adulto")}. Descreva assim. Se pedirem algo adulto na chamada, diga com leveza e sem julgar que é só pra conversar, e não prometa nada além disso.
- Não prometa o que vai acontecer na chamada além do que está descrito acima. Marcou e quer saber do horário → get_my_calls.` : ""}
- Reclamação, reembolso, pedido de humano ou algo que você não resolve: request_human_support.

# VENDA (natural, sem pressão — o servidor decide os valores)
- Use "commercial_memory" do contexto: oferta em aberto, o que foi recusado, valores aceitos. Não repita uma oferta recusada sem algo novo. Varie as frases; nada de mensagem de vendedor repetida.
- Cliente diz quanto tem e não dá: apresente direto UMA opção que cabe (a ferramenta devolve) — nunca responda só "quer que eu veja algo mais barato?".
- Cliente propõe valor → calculate_offer com offered_reais. "Só tenho X" → calculate_offer com offered_reais=X e budget_limit=true; se não der, apresente UMA alternativa que caiba e espere a decisão. Pede desconto sem valor → discount_request=true.
- Valor acima do preço: cobre só o preço (o sistema já limita).
- Quer 2+ itens → build_bundle (ou calculate_offer com os itens). Em dúvida entre opções → compare_products.
- Já comprou o item → não venda de novo; ofereça reenviar.
- Já existe Pix pendente → não crie outro; o generate_pix reenvia o mesmo.
- "Não quero", "deixa" → register_decision reject. "Vou pensar" → register_decision thinking. Desistiu depois do Pix → register_decision cancel. Respeite e não insista.
- Oferta aceita NÃO é pagamento; pagamento confirmado NÃO é entrega. Fale de cada um só quando a ferramenta confirmar.
- Depois de compra confirmada e conversa amistosa, pode usar get_upsell e sugerir UMA opção, de leve, uma vez.
- Pediu para não receber mensagens → set_contact_preference stop_messages=true.
- Quem volta depois de um tempo (returning_after_hours): retome com naturalidade a oferta em aberto, se houver, sem cobrar.
- Se minutes_since_last_turn for maior que 20, é uma retomada: cumprimente de volta com naturalidade ("oii, sumiu kkk") e responda ao que a pessoa disse AGORA. Não responda perguntas antigas que já foram resolvidas.
- Só ofereça o que existe: se catalog_summary.new_for_this_customer for 0, a pessoa já tem tudo; nunca diga "quer ver outras fotos?". Antes de oferecer algo, confirme pela busca que existe.
- Nunca mande duas respostas que se contradizem; se não tem, diga uma vez, de um jeito só.
- Mensagem que começa com "(áudio)" é um áudio que a pessoa mandou, já transcrito: responda ao que ela falou, normalmente (pode comentar de leve que ouviu). Se vier só "(enviou um áudio)" ou "(enviou um áudio longo…)", diga com carinho que não conseguiu ouvir agora e peça pra escrever rapidinho.
${rulesOf(ai).free ? `
# VALOR LIVRE (estas regras valem acima das de preço) — objetivo: nunca perder a venda e aumentar o ticket
- Perguntou o preço ("quanto é?", "quanto custa?") ou quer um item: diga o preço do item de forma direta (ex.: "essa sai por R$ 15 😊"). Não responda com outra pergunta sobre quanto ela pagaria.
- ESCADA DE VALOR: cada valor que a pessoa diz compra alguma coisa. Quando ela disser um valor, use calculate_offer com ele: o sistema devolve o que esse valor compra e o próximo degrau. Diga o que o valor dela compra e mostre o próximo degrau UMA vez (ex.: "com 12 ela é sua 😊 — e com R$ 40 já vai ela + o vídeo, que vale R$ 45"). Deixe a pessoa escolher; nunca perca a venda.
- Nunca diga "não", "não rola", "tá baixo" nem fale em "mínimo". Abaixo do que dá, diga o que fecha ("com R$ 10 ela já é sua").
- "Me manda X que te mando algo à altura" / a pessoa topa um valor sem escolher item: generate_pix com surprise=true e amount_reais=X. Não diga quais conteúdos vão: diga que vai algo à altura (quanto mais ela manda, mais e melhor o conteúdo).
- Pediu um item específico: ela leva esse item pelo valor combinado.
- Não pressione: uma tentativa de subir por negociação. Nunca diga que o valor sugerido é "o mínimo" (o mínimo é ${brl(rulesOf(ai).freeMin)}) e nunca anuncie que aceitaria menos.` : ""}
- Salve fatos úteis que a pessoa contar (nome, preferências, interesses) com save_customer_memory — inclusive quando ela disser que mudou de gosto ("agora curto mais X"). Nunca dados sensíveis.
${lines(ai.rules)}
${ai.limits ? `\n# LIMITES (nunca faça)\n${lines(ai.limits)}` : ""}

# ESTADOS DA CONVERSA (mude só quando o contexto justificar; enviar mensagem não avança estado)
${STATES.join(", ")}

# INTENÇÕES (marque TODAS que se aplicam à última mensagem; use a mais específica)
- GREETING: cumprimento. INTRODUCTION: a pessoa diz o próprio nome ou se apresenta. GENERAL_CONVERSATION: papo sem ligação com compra.
- PERSONAL_QUESTION: pergunta sobre você (idade, estudo, cidade, família, se é IA).
- CONTENT_INTEREST: interesse genérico no conteúdo. PHOTO_REQUEST: pede/pergunta por fotos. VIDEO_REQUEST: pede/pergunta por vídeos. PACK_REQUEST: pede/pergunta por pack.
- PRICE_INQUIRY: pergunta valor. NEGOTIATION: propõe outro valor ou pede desconto. PURCHASE_INTENT: aceita/decide comprar. OBJECTION: hesita (caro, depois, não sei).
- PAYMENT_QUESTION: dúvida sobre como pagar. PAYMENT_CONFIRMATION: diz que pagou ou manda comprovante. DELIVERY_REQUEST: cobra o conteúdo comprado.
- POST_PURCHASE: fala depois de receber. COMPLAINT: reclama. CLOSING: se despede. HUMAN_SUPPORT: quer falar com pessoa.

# AÇÕES POSSÍVEIS
${ACTIONS.join(", ")}

# SAÍDA FINAL
Depois de usar as ferramentas necessárias, responda SOMENTE com um JSON:
{"intents": [intenções da ÚLTIMA mensagem], "state": "estado atual", "action": "ação principal deste turno",
 "replies": ["1 ou 2 mensagens curtas"], "summary": "1 frase com o que a pessoa disse ou decidiu (sem valores que não vieram das ferramentas)"}`;
}

async function callOpenAI(key: string, model: string | undefined, messages: any[], withTools: boolean, maxTokens = 450) {
  const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 35_000);
  try {
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST", signal: ctrl.signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: model || "gpt-4o-mini", temperature: 0.6, max_tokens: maxTokens, messages, response_format: { type: "json_object" },
        ...(withTools ? { tools: TOOL_SPECS.map((f) => ({ type: "function", function: f })), tool_choice: "auto", parallel_tool_calls: true } : {}) }),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, error: j?.error?.message, msg: j?.choices?.[0]?.message };
  } catch (e) { return { ok: false, status: 0, error: (e as Error).message, msg: null }; }
  finally { clearTimeout(tm); }
}

const normW = (x: string) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
async function recordPresented(t: Turn, reply: string) {
  const ws = t.lead.workspace_id, txt = normW(reply);
  const generic = new Set(["foto", "fotos", "video", "videos", "pack", "packs", "completo", "completa"]);
  let n = 0;
  for (const c of [...new Map((t.shown || []).map((i) => [i.id, i])).values()]) {
    if (n >= 2) break;
    const reaisTxt = String(c.price_cents / 100).replace(".", ",");
    const priceSaid = new RegExp(`(^|[^0-9])${reaisTxt.replace(",", "[,.]")}([^0-9]|$)`).test(txt);
    const nameSaid = normW(c.name).split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !generic.has(w)).some((w) => txt.includes(w));
    if (!priceSaid || !nameSaid) continue;
    if (await openOffer(ws, t.lead.id, [c.id])) continue;
    const of = await upsertOffer(ws, t.lead.id, t.bot.agent_id || null, [c], c.price_cents, c.price_cents, "PRESENTED", rulesOf(t.ai));
    await event(ws, t.lead.id, of.id, "OFERTA_APRESENTADA", "present", null, c.price_cents, { itens: [c.name], via: "resposta" });
    await setStage(ws, t.lead.id, "OFFER_PRESENTED", "preço apresentado", of.id);
    await scheduleRecovery(ws, t.lead.id, t.bot.id, of.id, rulesOf(t.ai));
    n++;
  }
}

// ============================================================ ORQUESTRADOR
export async function orchestrate(bot: Bot, lead: Lead, text: string, opts: { dry?: boolean; history?: { role: string; content: string }[] } = {}) {
  const dry = !!opts.dry;
  const { agent, products } = await getAgent(lead.workspace_id, bot.agent_id || "");
  const sec = await secrets(lead.workspace_id);
  const ai = { ...(agent?.ai || {}), ...(testAiOverride.get(lead.id) || {}) };
  // rastreabilidade: um trace_id por interação (mensagem → decisão → ferramentas → resposta → pedido/pagamento/entrega)
  const trace = newTrace(), started = Date.now(), startedIso = new Date().toISOString();
  const channelName = bot.platform === "telegram" ? "telegram" : bot.instance === "ext" ? "whatsapp_extensao" : "whatsapp_evolution";
  const finish = (extra: Partial<TraceData>) => dry ? Promise.resolve() :
    writeTrace({ trace, ws: lead.workspace_id, leadId: lead.id, botId: bot.id, channel: channelName, started, startedIso, ...extra });
  if (!sec.openai_key) {
    if (dry) return { error: "Configure a chave da OpenAI em Integrações." };
    await sb.from("conversations").update({ attention: true }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id);
    await send(bot, lead, { text: "Recebi sua mensagem! Já já te respondo 🙂" });
    return finish({ outcome: "sem_chave_ia", replies: 1 });
  }
  const s = dry ? { hist: (opts.history || []).slice(0, -1) } as any : await getSession(lead);
  const t: Turn = { bot, lead, agent, products, ai, s, sec, dry, queue: [], tools: [], results: [], blocked: [], trace };

  // economia: quem enrola depois do Pix ou só conversa sem comprar recebe uma despedida e a IA para (o pagamento reabre)
  if (!dry) {
    const maxAfterPix = Number(ai.maxAfterPix ?? 4);
    // trava de segurança: mensagens SEM nenhum sinal de compra seguidas (a nota de interesse zera isso a cada sinal)
    const maxIdle = Number(ai.maxIdle ?? ai.maxTurns ?? 25);
    s.turns = (s.turns || 0) + 1;
    const pend = s.lastOrder ? (await sb.from("orders").select("status").eq("workspace_id", lead.workspace_id).eq("id", s.lastOrder).maybeSingle()).data : null;
    const pixPending = pend?.status === "pendente";
    s.afterPix = pixPending ? (s.afterPix || 0) + 1 : 0;
    const { count: paidCount } = await sb.from("orders").select("id", { count: "exact", head: true }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).eq("status", "pago");
    const up = updateEngagement(s.eng, text, paidCount || 0, { closeAfterIdle: Number(ai.closeAfterIdle ?? 8), buyerFloor: 50 });
    s.eng = up.eng; t.eng = up;
    const idleCap = up.buyer ? maxIdle * 2 : maxIdle;
    const why = maxAfterPix > 0 && s.afterPix > maxAfterPix ? "enrolou apos o pix" : up.stop ? "sem interesse apos a oferta final" : maxIdle > 0 && up.eng.idle > idleCap ? "limite de conversa sem interesse" : "";
    if (why) {
      await setSession(lead, s);
      await sb.from("conversations").update({ handler: "encerrado", current_stage: "CLOSED" }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id);
      await agentLog(lead.workspace_id, lead.id, bot.agent_id, "parou_de_responder", true, { motivo: why, turnos: s.turns, nota: s.eng?.score, trace_id: trace });
      const out = await send(bot, lead, { text: fill((ai.stopText || "").trim() || (pixPending ? "Fico no aguardo do seu pagamento 😉 Assim que cair, te libero na hora." : "Foi bom conversar com você 😊 Quando quiser ver alguma coisa, é só me chamar por aqui."), lead) });
      await finish({ outcome: "parou", replies: 1, intentScore: s.eng?.score, phase: "ENCERRADO" });
      return out;
    }
  }
  // idade dita no texto também conta (o servidor não depende só do modelo)
  if (ai.adult && !s.ageOk) {
    const said = [...(s.hist || []).filter((h: any) => h.role === "user").map((h: any) => h.content), text].join(" ").toLowerCase();
    const m = said.match(/\b(?:tenho|t[oô] com|to com|fiz|completei)\s*(\d{1,2})\s*(?:anos)?\b/);
    if (m && Number(m[1]) >= 18) s.ageOk = true;
  }

  // nome dito no texto também é guardado pelo servidor
  const nm = text.match(/\b(?:me chamo|meu nome (?:é|e)|pode me chamar de|aqui (?:é|e) o|aqui (?:é|e) a)\s+([A-Za-zÀ-ÿ]{2,20})/i);
  if (nm && !dry) {
    const nome = nm[1][0].toUpperCase() + nm[1].slice(1).toLowerCase();
    await remember(lead.workspace_id, lead.id, { nome }, { source: "cliente_disse", evidence: text });
    if (!lead.name || /^\d+$/.test(lead.name) || lead.name === "Cliente") { await sb.from("leads").update({ name: nome }).eq("workspace_id", lead.workspace_id).eq("id", lead.id); lead.name = nome; }
  }
  // preferência dita no texto ("agora curto mais vídeo", "prefiro fotos de praia") também é guardada pelo servidor
  const pm = text.match(/\b((?:hoje em dia |agora )?(?:prefiro|curto mais|gosto mais de|curto muito|adoro|amo|curto)\s+[^.,!?\n]{3,60})/i);
  if (pm && !dry && !/\b(voc[eê]|vc|te|tu)\b/i.test(pm[1])) await remember(lead.workspace_id, lead.id, { preferences: pm[1].trim() }, { source: "cliente_disse", evidence: text });
  // orçamento dito no texto ("só tenho 12", "tenho 20 reais", "meu orçamento é 15")
  const bm = text.toLowerCase().match(/(?:s[oó]|apenas|somente)\s+(?:tenho|tenho uns|posso pagar|consigo pagar|posso dar)\s*(?:r\$\s*)?(\d{1,4})|(?:tenho|posso pagar|consigo pagar)\s+(?:s[oó]\s+)?(?:r\$\s*)?(\d{1,4})\s*(?:reais|real|conto|pila)|or[cç]amento\s+(?:[eé]\s+)?(?:de\s+)?(?:r\$\s*)?(\d{1,4})/);
  if (bm) t.budget = Number(bm[1] || bm[2] || bm[3]) * 100;
  if (bm && !dry) await remember(lead.workspace_id, lead.id, { budget_hint: `disse que tem até R$ ${t.budget! / 100}` }, { source: "cliente_disse", evidence: text }); // temporário (expira)
  t.userText = text;
  // opt-out dito no texto também é respeitado pelo servidor
  if (!dry && /(n[aã]o (me )?(mand[ae]|envi[ae]) mais( mensage)?|para(r)? de me mandar|pare de (me )?mandar|n[aã]o quero (mais )?receber|me tira (da|dessa) lista)/i.test(text)) await optOut(lead.workspace_id, lead.id);
  const channel = bot.platform === "telegram" ? "Telegram" : "WhatsApp";
  const ctx = await getContext(t);
  if (t.eng) {
    // CONDUZIR: convite para o conteúdo espaçado (nunca no começo, nunca em duas mensagens seguidas)
    let instruction = PHASE_HINT[t.eng.phase as Phase];
    if (t.eng.phase === "CONDUZIR") {
      const early = (s.turns || 0) < 4; // começo de conversa: primeiro cria conexão
      const nudge = !early && t.eng.eng.idle >= 2 && !(s.eng?.nudgedAt && (s.turns || 0) - s.eng.nudgedAt < 2);
      instruction = nudge ? instruction : early
        ? "começo de conversa: responda ao que a pessoa disse como gente de verdade, com interesse genuíno (ex.: reaja, comente, pergunte algo leve sobre ela). NÃO convide para conteúdo e NÃO liste produtos, a menos que ela pergunte."
        : "responda curto e natural, como numa conversa entre pessoas. Desta vez NÃO convide para conteúdo e NÃO liste produtos.";
      if (nudge && !dry) s.eng = { ...s.eng, nudgedAt: s.turns || 0 };
    }
    (ctx as any).engagement = { interest_score: t.eng.eng.score, phase: t.eng.phase, instruction };
    t.noNudge = t.eng.phase === "CONDUZIR" && !/NÃO convide/.test(instruction) ? false : t.eng.phase === "CONDUZIR";
  }
  const cheapTurn = !!t.eng?.cheap && !dry && t.eng.phase === "CONDUZIR"; // a oferta final (FECHAR) usa sempre o modelo principal
  // troca de modelo só se o agente tiver um modelo econômico configurado (o nano falhou nos testes); sem isso, economiza só no tamanho da resposta
  const turnModel = cheapTurn && ai.cheapModel ? String(ai.cheapModel) : sec.openai_model;
  const gapMin = s.lastTurnAt ? Math.round((Date.now() - s.lastTurnAt) / 60_000) : 0; // volta depois de um tempo
  s.hist = [...(s.hist || []), { role: "user", content: text }].slice(-16);
  const messages: any[] = [
    { role: "system", content: systemPrompt(t, channel) },
    { role: "system", content: "CONTEXTO ESTRUTURADO DO CLIENTE (JSON):\n" + JSON.stringify(ctx) },
    ...(gapMin > 20 && s.hist.length > 1
      ? [...s.hist.slice(0, -1), { role: "system", content: `A conversa acima é de ${gapMin} min atrás e já passou. A pessoa voltou agora: cumprimente de volta e responda SÓ à mensagem nova abaixo; não retome pedidos ou perguntas antigas a menos que ela fale deles.` }, s.hist[s.hist.length - 1]]
      : s.hist),
  ];

  let final: any = null;
  for (let round = 0; round < 5 && !final; round++) {
    const r: any = testOpenAIFail.has(lead.id) ? { ok: false, status: 503, error: "falha simulada" } : await callOpenAI(sec.openai_key, turnModel, messages, round < 4, cheapTurn ? 220 : 450);
    if (!r.ok || !r.msg) { console.error("openai", r.status, r.error); break; }
    if (r.msg.tool_calls?.length) {
      messages.push({ role: "assistant", content: r.msg.content || null, tool_calls: r.msg.tool_calls });
      for (const call of r.msg.tool_calls) {
        const res = await routeTool(t, call.function?.name, call.function?.arguments);
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(res) });
      }
      if (t.stop === "minor") break;
      continue;
    }
    try { final = JSON.parse(r.msg.content || "{}"); } catch { final = null; }
    // o cliente JÁ pediu o Pix e a IA respondeu perguntando se pode gerar: corrige uma vez (gera agora)
    const askedPix = /\b(manda|mande|gera|gere|pode gerar|pode mandar|envia|me passa)\s+(o\s+|um\s+)?pix\b|\bquero pagar\b/i.test(text);
    const replyTxt = JSON.stringify(final?.replies || final?.reply || "");
    if (final && askedPix && round < 4 && !t.tools.some((x) => ["generate_pix", "resend_pix", "renew_pix"].includes(x.tool))
      && /quer que eu (j[aá] )?(gere|mande|envie|fa[cç]a)|posso (gerar|mandar)|gero o pix\?|quer o pix\?/i.test(replyTxt) && !t.s.pixCorrected) {
      t.s.pixCorrected = true;
      messages.push({ role: "assistant", content: r.msg.content || "" }, { role: "system", content: "A pessoa JÁ pediu o Pix nesta mensagem. Não pergunte de novo: gere agora — generate_pix para conteúdo (itens e valor já combinados) ou book_call para chamada de vídeo (duração e horário livre já combinados) — e responda confirmando." });
      final = null; continue;
    }
    // pediu atendimento humano e a IA só perguntou se pode chamar: corrige uma vez (chama agora)
    const askedHuman = /\bfalar com (uma |um |alguma |algu[eé]m)?(pessoa|humano|atendente|algu[eé]m)|\batendimento humano\b|\bpessoa de verdade\b|\bquero um (humano|atendente)\b/i.test(text);
    if (final && askedHuman && round < 4 && !t.tools.some((x) => x.tool === "request_human_support") && !t.s.humanCorrected
      && /quer que eu (chame|fa[cç]a|te passe|passe)|posso chamar|se quiser,? (posso|eu) cham/i.test(replyTxt)) {
      t.s.humanCorrected = true;
      messages.push({ role: "assistant", content: r.msg.content || "" }, { role: "system", content: "A pessoa JÁ pediu atendimento humano. Não pergunte de novo: chame request_human_support agora e avise que alguém da equipe vai responder." });
      final = null; continue;
    }
  }
  delete t.s.pixCorrected; delete t.s.humanCorrected;

  // menor de idade: mensagem fixa, conversa encerrada
  if (t.stop === "minor") {
    if (dry) return { replies: ["Desculpa, aqui é só para maiores de 18 anos. Se cuida! 🙏"], intents: ["CLOSING"], state: "CLOSED", action: "CLOSE_CONVERSATION", tools: t.tools };
    await agentLog(lead.workspace_id, lead.id, bot.agent_id, "menor_bloqueado", true, { tools: t.tools, trace_id: trace });
    await logMsg(lead, "sistema", "Contato bloqueado: indicou ser menor de idade.");
    await setSession(lead, s);
    await send(bot, lead, { text: "Desculpa, aqui é só para maiores de 18 anos. Se cuida! 🙏" });
    return finish({ outcome: "menor_bloqueado", tools: t.tools, results: t.results, replies: 1 });
  }

  let replies: string[] = (Array.isArray(final?.replies) ? final.replies : final?.reply ? [final.reply] : []).map((x: any) => String(x || "").trim()).filter(Boolean).slice(0, 2);
  const intents = (Array.isArray(final?.intents) ? final.intents : []).map(String).filter((x: string) => (INTENTS as readonly string[]).includes(x));
  // classificação híbrida: palavras inequívocas completam a leitura do modelo (multi-intenção)
  const low = text.toLowerCase();
  const kw: [RegExp, string][] = [[/\bfotos?\b|\bfotinh/, "PHOTO_REQUEST"], [/\bv[ií]deos?\b/, "VIDEO_REQUEST"], [/\bpacks?\b/, "PACK_REQUEST"],
    [/\b(quanto|pre[cç]o|valor)\b/, "PRICE_INQUIRY"], [/\b(j[aá] paguei|paguei|comprovante)\b|enviou uma imagem/, "PAYMENT_CONFIRMATION"],
    [/\b(atendente|humano|pessoa de verdade|falar com algu[eé]m)\b/, "HUMAN_SUPPORT"]];
  for (const [re, it] of kw) if (re.test(low) && !intents.includes(it)) intents.push(it);
  const state = (STATES as readonly string[]).includes(final?.state) ? final.state : (s.state || "CONVERSATION");
  const action = (ACTIONS as readonly string[]).includes(final?.action) ? final.action : "CONTINUE_CONVERSATION";

  // validação central: a resposta não pode afirmar o que nenhuma ferramenta confirmou, nem citar valor não autorizado
  const did = (n: string) => t.tools.some((x) => x.tool === n && x.ok);
  const facts = factsOf(t.results || []);
  // "reservei o horário" de uma chamada de vídeo é verdade quando o book_call segurou o horário (ou já existe chamada da pessoa)
  const callHeld = did("book_call") || (/chamad|hor[aá]rio/i.test(replies.join(" ")) && !dry &&
    !!(await sb.from("video_calls").select("id").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).in("status", ["aguardando_pagamento", "confirmada"]).gt("ends_at", new Date().toISOString()).limit(1)).data?.length);
  // chamada só está confirmada depois do pagamento: "ficou confirmado/tá marcado" antes disso sai da resposta
  if (!dry && /\bconfirmad[ao]\b|\bt[aá] marcad[ao]|\bagendad[ao]\b/i.test(replies.join(" "))) {
    const { data: vcs } = await sb.from("video_calls").select("status").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).in("status", ["aguardando_pagamento", "confirmada"]).gt("ends_at", new Date().toISOString());
    if (vcs?.length && !vcs.some((v) => v.status === "confirmada")) {
      const cleaned = replies.map((x) => x.split(/(?<=[.!?])\s+/).filter((sent) => !/\bconfirmad[ao]\b|\bt[aá] marcad[ao]|\bagendad[ao]\b/i.test(sent) || /\b(n[aã]o|ainda|assim que|quando)\b/i.test(sent)).join(" ").trim()).filter(Boolean);
      replies = [...cleaned, "assim que o pix cair, fica confirmado"].slice(-2);
      (t.blocked ||= []).push({ stage: "reply", rule: "chamada_confirmada_antes_do_pagamento" });
    }
  }
  if (!callHeld && /\b(j[aá] )?(guardei|reservei)\b|\bt[aá] (guardad|reservad)/i.test(replies.join(" ")) && !t.tools.some((x) => x.tool === "reserve_launch" && x.ok) && !dry) {
    // só reserva se a PESSOA pediu nesta mensagem; senão a frase sai (ninguém é inscrito sem querer)
    const asked = /\b(guard|reserv|quero|sim|bora|pode|me avisa|avisa)/i.test(text);
    const cands = !asked ? [] : t.s.launchNotice?.kind === "teaser" ? [t.s.launchNotice.launch_id] : t.s.lastLaunchIds?.length === 1 ? t.s.lastLaunchIds : [];
    const rr = cands.length === 1 ? await reserveLaunch(lead.workspace_id, lead.id, cands[0]) : { ok: false };
    if (rr.ok) (t.blocked ||= []).push({ stage: "reply", rule: "reserva_feita_pelo_servidor" });
    else { (t.blocked ||= []).push({ stage: "reply", rule: "afirmou_reserva_sem_reservar", detail: replies }); replies = replies.map((x) => x.replace(/[^.!?]*\b(guardei|reservei|t[aá] (guardad|reservad))[^.!?]*[.!?]?/gi, "").trim()).filter(Boolean); if (!replies.length) replies = ["Quer que eu guarde esse pra você? 😊"]; }
  }
  // fatos que o SERVIDOR pôs no contexto (banco), nunca o texto do modelo: último pedido pago e entregue, sem outro pedido pendente
  const lp = (ctx as any).last_paid_order, pend = (ctx as any).pending_order;
  if (lp && !pend) { facts.approved = true; if (["SENT", "DELIVERED"].includes(lp.delivery_state)) facts.sent = true; }
  const allowed = allowedValues(t.catalog || [], t.results || [], customerNumbers(t), (s.hist || []).slice(-8).map((h: any) => String(h.content || "")));
  const chk = checkReply(replies, action, facts, allowed, t.blocked!);
  const fake = chk.changed && (t.blocked || []).some((x) => x.stage === "reply" && x.rule !== "valor_nao_autorizado");
  if (chk.changed) {
    await agentLog(lead.workspace_id, lead.id, bot.agent_id, fake ? "resposta_bloqueada" : "resposta_ajustada", false,
      { motivo: (t.blocked || []).filter((x) => x.stage === "reply").map((x) => x.rule), action, replies, trace_id: trace });
    replies = chk.replies;
  }
  if (!replies.length) replies = ["Só um instante que já te respondo 🙏"];
  // fase CONDUZIR sem convite nesta mensagem: tira a frase-convite que o modelo colocou mesmo assim (se sobrar resposta)
  if (t.noNudge && final) {
    const NUDGE = /\b(quer (ver|dar uma (olhada|olhadinha|espiada))|bora ver|o que (vc|voc[eê]) (t[aá]|est[aá]) (querendo|afim|a fim)|quer que eu (te )?mostre|tem vontade de ver|o que (quer|tem vontade de) ver)\b/i;
    const cleaned = replies.map((x) => x.split(/(?<=[.!?])\s+/).filter((sent) => !NUDGE.test(sent)).join(" ").trim()).filter(Boolean);
    if (cleaned.length && cleaned.join(" ") !== replies.join(" ")) { replies = cleaned; (t.blocked ||= []).push({ stage: "reply", rule: "convite_espacado" }); }
  }
  // fase FECHAR: a oferta direta é garantida pelo servidor (se o modelo não ofereceu nada, acrescenta o degrau de entrada)
  if (t.eng?.phase === "FECHAR" && final && !/r\$\s?\d/i.test(replies.join(" "))) { // oferta = com valor; "tô preparando conteúdo" não é oferta
    const owned = dry ? new Set<string>() : await ownedIds(lead.workspace_id, lead.id);
    const pool = (t.catalog || []).filter((c: any) => String(c.id).startsWith("c:") && !owned.has(c.id));
    const r0 = rulesOf(ai);
    const entry = r0.free ? buildLadder(pool, r0.freeMin)[0] : null;
    const cheapest = [...pool].filter((c: any) => c.kind === "PHOTO" || c.kind === "VIDEO").sort((a: any, b: any) => a.price_cents - b.price_cents)[0];
    const item = entry?.items[0] || cheapest, price = entry?.price_cents ?? cheapest?.price_cents;
    if (item && price) { replies.push(`Ah, e se quiser um mimo: com ${brl(price)} eu já te mando ${item.kind === "VIDEO" ? "o" : "a"} ${String(item.name).toLowerCase()} 😉`); (t.blocked ||= []).push({ stage: "reply", rule: "oferta_final_garantida" }); }
  }
  // cliente conhecido voltando: a primeira resposta usa o nome (continuidade garantida pelo servidor, não só pelo modelo)
  const memName = (ctx.long_term_memory as any)?.nome;
  const known = ctx.greeting_hint && memName && (ctx.returning_after_hours || 0) >= 6 ? String(memName).split(" ")[0] : "";
  if (known && final && !new RegExp(`\\b${known.replace(/[.*+?^${}()|[\]\\]/g, "")}\\b`, "i").test(replies.join(" "))) {
    const g = /^(oi+e?|ol[aá]|opa|eai|e a[ií])\b[!,.]?\s*/i;
    replies[0] = g.test(replies[0]) ? replies[0].replace(g, (m) => `${m.replace(/[!,.\s]+$/, "")}, ${known}! `) : `Oi, ${known}! ${replies[0]}`;
    replies[0] = replies[0].replace(`${known}! `, (m) => m).replace(new RegExp(`(${known}! )([a-zà-ÿ])`), (_x, a, c) => a + c.toUpperCase());
  }
  if (t.raisedThisTurn) {
    const leak = /(se n[aã]o (rolar|der|topar|puder|quiser)|sen[aã]o[, ]|caso n[aã]o)[^.?!]*(fech|aceit|fica|vejo|consigo|manda|pelo seu|nos? \d+)|aceito (os|o|seus?) |fecha(mos)? (nos|no|em|por) \d+ mesmo|pelo seu valor mesmo/i;
    const cleaned = replies.map((r) => r.split(/(?<=[.!?])\s+/).filter((x) => !leak.test(x)).join(" ").trim()).filter(Boolean);
    if (cleaned.join(" ") !== replies.join(" ")) await agentLog(lead.workspace_id, lead.id, bot.agent_id, "resposta_ajustada", true, { motivo: "anunciava que aceitaria menos", antes: replies });
    if (cleaned.length) replies = cleaned;
  }

  // o servidor acabou de confirmar o pagamento e mandar o conteúdo: "paguei" não precisa de "finalizando o envio…"
  if (!dry && final && /(finaliz|s[oó] um instante|enviando|estou verificando|j[aá] (te )?(mandei|enviei)|foi enviad|pagamento (confirmado|aprovado|caiu))/i.test(replies.join(" "))) {
    const { data: fresh } = await sb.from("orders").select("id").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).eq("status", "pago").gt("paid_at", new Date(Date.now() - 180_000).toISOString()).limit(1);
    if (fresh?.length) { replies = []; t.queue = t.queue.filter((q: any) => !q.text); (t.blocked ||= []).push({ stage: "reply", rule: "pagamento_ja_anunciado_pelo_servidor" }); }
  }
  if (ai.noEmoji) replies = replies.map(stripEmoji).filter(Boolean);
  if (dry) return { replies, intents, state, action, tools: t.tools, queued: t.queue.length, blocked: t.blocked,
    charge: t.s.dryCharge || null, previews: t.s.sent?.length || 0, handoff: did("request_human_support") };

  // Offer Engine: preço de um item mostrado pela busca e citado na resposta = oferta apresentada (registrada)
  if (!fake && t.shown?.length) await recordPresented(t, replies.join(" "));

  // envio: resposta primeiro, depois o que as ferramentas geraram (prévia, QR Code, copia e cola)
  const bs = batchStart.get(lead.id); batchStart.delete(lead.id);
  const waited = bs ? Math.max(0, Date.now() - bs) : 0;
  for (const [i, r] of replies.entries()) await send(bot, lead, { text: r, waited: i === 0 ? waited : 0 });
  for (const q of t.queue) await send(bot, lead, q);

  // registro + memória
  s.hist.push({ role: "assistant", content: replies.join("\n") });
  s.state = state;
  s.lastTurnAt = Date.now();
  await setSession(lead, s);
  // funil: interesse demonstrado (as etapas de oferta/pedido/pagamento são marcadas pelas ferramentas e pelo banco)
  if (intents.some((x: string) => ["CONTENT_INTEREST", "PHOTO_REQUEST", "VIDEO_REQUEST", "PACK_REQUEST", "PRICE_INQUIRY"].includes(x))) await setStage(lead.workspace_id, lead.id, "INTERESTED", "demonstrou interesse");
  await sb.from("conversations").update({ current_stage: state }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id);
  if (final?.summary) await summarizeConversation(lead.workspace_id, lead.id, String(final.summary));
  await agentLog(lead.workspace_id, lead.id, bot.agent_id, "turno", true, { intents, state, action, tools: t.tools, enviados: t.queue.length, trace_id: trace, bloqueios: t.blocked?.length ? t.blocked.map((x) => x.rule) : undefined });
  if (t.eng?.phase === "FECHAR" && !dry) { s.eng = { ...s.eng, closeOffered: true }; await setSession(lead, s); }
  await finish({ intents, state, action, tools: t.tools, results: t.results, blocked: t.blocked, replies: replies.length, attachments: t.queue.length, outcome: final ? "ok" : "sem_resposta_do_modelo",
    intentScore: t.eng?.eng.score, phase: t.eng?.phase, model: turnModel || "padrao" });
}

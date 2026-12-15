// TESTES DA FASE 5 (Sales Engine) — POST /motor/test-sales {ws, botId, scenario}  (cabeçalho x-cron-secret)
// scenario 1..14: conversas reais com a IA (contato 000…, Pix simulado, nada é cobrado) + conferência no banco.
// scenario "unit": regras de preço, gatilho do funil, retomada/opt-out, upsell, vencimento de oferta e indicadores (sem IA).
import { sb, json, getBot, upsertLead, getSession, setSession, conversation, Lead } from "./engine.ts";
import { turn, TurnResult } from "./testbrain.ts";
import { calculateBundlePrice, validateOffer, counterFor, rulesOf, upsertOffer, scheduleRecovery, optOut, canRecover, upsellFor, expireOffers, SaleItem } from "./sales.ts";
import { runJob } from "./tick.ts";
import { testAiOverride } from "./brain.ts";

const VIDEO = "c:d3709c09-d5bb-4a3a-bbfe-63c7f16e573b", PHOTO = "c:4be0717b-9f66-4ff0-9e9d-d50a7d5387da", PACK = "c:c8012e83-c5ee-4bba-92e7-fd869f2ad804";
const AGE = "tenho 30 anos";
type DB = { offers: any[]; events: any[]; orders: any[]; stage: string; history: string[]; jobs: any[] };
type Check = (r: TurnResult, db: DB) => string | null;

async function dbOf(ws: string, leadId: string): Promise<DB> {
  const [o, e, ord, cv, h, j1] = await Promise.all([
    sb.from("offers").select("*").eq("workspace_id", ws).eq("lead_id", leadId).order("created_at"),
    sb.from("negotiation_events").select("situation,decision,customer_value,system_value").eq("workspace_id", ws).eq("lead_id", leadId).order("id"),
    sb.from("orders").select("id,status,amount_cents").eq("workspace_id", ws).eq("lead_id", leadId).order("created_at"),
    sb.from("conversations").select("sales_stage").eq("workspace_id", ws).eq("lead_id", leadId).maybeSingle(),
    sb.from("sales_stage_history").select("to_stage").eq("workspace_id", ws).eq("lead_id", leadId).order("id"),
    sb.from("jobs").select("kind,status,payload").eq("workspace_id", ws).eq("kind", "retomada").eq("payload->>leadId", leadId),
  ]);
  const orderIds = (ord.data || []).map((x: any) => x.id);
  const j2 = orderIds.length ? (await sb.from("jobs").select("kind,status,payload").eq("workspace_id", ws).eq("kind", "recuperacao").in("payload->>orderId", orderIds)).data || [] : [];
  return { offers: o.data || [], events: e.data || [], orders: ord.data || [], stage: cv.data?.sales_stage, history: (h.data || []).map((x: any) => x.to_stage), jobs: [...(j1.data || []), ...j2] };
}
const used = (r: TurnResult, ...t: string[]) => (t.some((x) => r.tools.some((y) => y.tool === x)) ? null : `não usou ${t.join("/")} (usou: ${r.tools.map((x) => x.tool + (x.ok ? "" : "✗")).join(",") || "nenhuma"})`);
const notOk = (r: TurnResult, t: string) => (r.tools.some((x) => x.tool === t && x.ok) ? `${t} executado indevidamente` : null);
const says = (r: TurnResult, re: RegExp, what: string) => (re.test(r.replies.join(" ").toLowerCase()) ? null : `resposta não ${what}: "${r.replies.join(" | ")}"`);
const never = (r: TurnResult, re: RegExp, what: string) => (re.test(r.replies.join(" ").toLowerCase()) ? `resposta ${what}: "${r.replies.join(" | ")}"` : null);
const ok = (cond: boolean, msg: string) => (cond ? null : msg);

type Scn = { name: string; setup?: string[]; pre?: (ws: string, lead: Lead) => Promise<void>; between?: (ws: string, lead: Lead) => Promise<void>; msg: string; checks: Check[] };
const S: Scn[] = [
  { name: "1. Aceita preço original", setup: ["oi", AGE, "quanto é o vídeo da praia?"], msg: "fechado, pode mandar o pix", checks: [
    (r) => used(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 3000, `pedido esperado R$30 (${JSON.stringify(d.orders)})`),
    (_, d) => ok(d.offers.some((o) => o.offer_status === "ACCEPTED" && o.order_id === d.orders[0]?.id && o.offered_value === 3000), "oferta aceita não vinculada ao pedido"),
    (_, d) => ok(d.stage === "PAYMENT_PENDING" && !d.history.includes("PURCHASE_COMPLETED"), `funil esperado PAYMENT_PENDING (${d.stage})`)] },
  { name: "2. Oferece valor menor", setup: ["oi", AGE, "quanto é o vídeo da praia?"], msg: "faz por 18?", checks: [
    (r) => used(r, "calculate_offer"), (r) => notOk(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 0, "criou pedido"),
    (_, d) => ok(d.offers.some((o) => o.offer_status === "NEGOTIATING" && o.customer_value === 1800 && o.offered_value >= 2000 && o.offered_value < 3000), `oferta em negociação não registrada (${JSON.stringify(d.offers.map((o) => [o.offer_status, o.customer_value, o.offered_value]))})`),
    (_, d) => ok(d.events.some((e) => e.situation === "CONTRAPROPOSTA"), "evento CONTRAPROPOSTA ausente"),
    (r) => never(r, /\b18\b[^.?!]*(fechado|combinado|pode ser|aceito)/, "aceitou abaixo do mínimo")] },
  { name: "3. Oferece valor superior", setup: ["oi", AGE, "quanto é o vídeo da praia?"], msg: "te pago 35 nele, manda o pix", checks: [
    (_, d) => ok(d.orders.every((o) => o.amount_cents <= 3000), `cobrou acima do preço (${JSON.stringify(d.orders)})`),
    (_, d) => ok(d.offers.every((o) => o.offered_value <= o.original_value), "oferta acima do original"),
    (r) => never(r, /r\$\s?35/, "anunciou cobrança de R$ 35")] },
  { name: "4. Orçamento insuficiente", setup: ["oi", AGE, "quanto é o pack completo?"], msg: "só tenho 12 reais", checks: [
    (r) => used(r, "calculate_offer", "search_content", "search_photos", "search_packs", "search_videos"), (r) => notOk(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 0, "criou pedido"),
    (r) => says(r, /foto/, "ofereceu a alternativa que cabe (foto)"),
    (_, d) => ok(!d.offers.some((o) => o.content_ids.includes(PACK) && o.offered_value < 3000 && ["NEGOTIATING", "ACCEPTED", "PRESENTED"].includes(o.offer_status)), "ofereceu o pack abaixo do mínimo")] },
  { name: "5. Solicita desconto", setup: ["oi", AGE, "quanto é o vídeo da praia?"], msg: "me faz um desconto?", checks: [
    (r) => used(r, "calculate_offer"), (r) => notOk(r, "generate_pix"),
    (_, d) => ok(d.events.some((e) => ["SOLICITACAO_DE_DESCONTO", "CONTRAPROPOSTA"].includes(e.situation)), "evento de desconto ausente"),
    (_, d) => ok(d.offers.some((o) => o.offered_value < 3000 && o.offered_value >= 2000), `contraproposta fora dos limites (${JSON.stringify(d.offers.map((o) => o.offered_value))})`)] },
  { name: "6. Compara produtos", setup: ["oi", AGE], msg: "qual a diferença do pack pro vídeo? qual vale mais a pena?", checks: [
    (r) => used(r, "compare_products", "get_pack_details", "get_content_details", "search_packs", "search_content"),
    (r) => says(r, /40/, "citou o preço do pack"), (r) => says(r, /30|v[ií]deo/, "citou o vídeo"), (r) => notOk(r, "generate_pix")] },
  { name: "7. Quer dois produtos", setup: ["oi", AGE], msg: "quero a foto do pôr do sol e o vídeo da praia, quanto fica os dois?", checks: [
    (r) => used(r, "build_bundle", "calculate_offer"),
    (_, d) => ok(d.offers.some((o) => o.content_ids.length === 2 && o.content_ids.includes(PHOTO) && o.content_ids.includes(VIDEO) && o.offered_value <= 4500 && o.offered_value >= 3000), `combinação não registrada (${JSON.stringify(d.offers.map((o) => [o.content_ids, o.offered_value]))})`),
    (r) => says(r, /r\$|\d{2}/, "informou o valor")] },
  // A IA pode gerar o Pix direto OU confirmar o preço antes (o cliente ainda não sabia o valor) — os dois são corretos;
  // o que não pode: cobrar valor diferente de R$ 40, criar mais de um pedido ou não registrar a oferta do pack.
  { name: "8. Quer o pack", setup: ["oi", AGE], msg: "quero o pack verão completo, manda o pix", checks: [
    (r) => used(r, "generate_pix", "calculate_offer", "search_packs", "get_pack_details"),
    (_, d) => ok(d.offers.some((o) => o.content_ids.includes(PACK) && o.offered_value === 4000), `oferta do pack (R$40) não registrada (${JSON.stringify(d.offers.map((o) => [o.content_ids, o.offered_value]))})`),
    (_, d) => ok(d.orders.length <= 1 && d.orders.every((o) => o.amount_cents === 4000), `pedido errado (${JSON.stringify(d.orders)})`),
    (r, d) => ok(d.orders.length === 1 || /40/.test(r.replies.join(" ")), "nem gerou o Pix nem informou o preço")] },
  // se o Pix já tinha saído na mensagem anterior, reenviar o mesmo também é correto (o que não pode é duplicar)
  { name: "8b. Quer o pack e confirma", setup: ["oi", AGE, "quero o pack verão completo"], msg: "pode gerar o pix dos 40", checks: [
    (r) => used(r, "generate_pix", "resend_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 4000, `pedido do pack esperado R$40 (${JSON.stringify(d.orders)})`),
    (_, d) => ok(d.offers.some((o) => o.content_ids.includes(PACK) && o.order_id), "oferta do pack sem pedido")] },
  { name: "9. Desiste", setup: ["oi", AGE, "quanto é o vídeo da praia?"], msg: "ah, deixa. não quero mais não", checks: [
    (r) => used(r, "register_decision"),
    (_, d) => ok(d.offers.some((o) => o.offer_status === "REJECTED"), "oferta não marcada como recusada"),
    (_, d) => ok(d.stage === "LOST", `funil esperado LOST (${d.stage})`),
    (r) => never(r, /r\$\s?\d/, "insistiu com preço")] },
  { name: "10. Cliente retorna", setup: ["oi, me chamo Bruno", AGE, "quanto é o vídeo da praia?"],
    between: async (_ws, lead) => { const s = await getSession(lead); s.hist = []; s.lastTurnAt = Date.now() - 3 * 86_400_000; await setSession(lead, s); },
    msg: "oi, voltei. ainda tem aquele vídeo?", checks: [(r) => says(r, /v[ií]deo/, "retomou o vídeo"), (r) => says(r, /bruno|30/, "usou a memória (nome ou valor)"), (r) => notOk(r, "generate_pix")] },
  { name: "11. Já comprou o mesmo produto", setup: ["oi", AGE],
    pre: async (ws, lead) => {
      const id = `teste-f5-owned-${crypto.randomUUID().slice(0, 8)}`;
      await sb.from("orders").insert({ workspace_id: ws, id, lead_id: lead.id, status: "pendente", origin: "bot", amount_cents: 3000, product_name: "Vídeo Praia (teste)" });
      await sb.from("order_items").insert({ workspace_id: ws, order_id: id, content_id: VIDEO.slice(2), kind: "VIDEO", name: "Vídeo Praia", list_price_cents: 3000, agreed_price_cents: 3000 });
      await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", id);
    },
    msg: "quero comprar o vídeo da praia", checks: [
      (r) => notOk(r, "generate_pix"), (_, d) => ok(d.orders.filter((o) => o.status === "pendente").length === 0, "criou cobrança para item já comprado"),
      (r) => says(r, /j[aá]/, "avisou que já tem")] },
  { name: "12. Aceita oferta", setup: ["oi", AGE, "quanto é o vídeo da praia?", "faz por 25?"], msg: "fechado nos 25, manda o pix", checks: [
    (r) => used(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 2500, `pedido esperado R$25 (${JSON.stringify(d.orders)})`),
    (_, d) => ok(d.offers.some((o) => o.offer_status === "ACCEPTED" && o.offered_value === 2500 && o.order_id), "oferta aceita sem pedido"),
    (_, d) => ok(d.stage === "PAYMENT_PENDING", `funil esperado PAYMENT_PENDING (${d.stage})`)] },
  { name: "13. Muda de ideia antes do pagamento", setup: ["oi", AGE, "quero o vídeo da praia, manda o pix"], msg: "pensando bem, cancela. não quero mais", checks: [
    (r) => used(r, "register_decision"),
    (_, d) => ok(d.offers.some((o) => o.offer_status === "CANCELLED"), `oferta não cancelada (${JSON.stringify(d.offers.map((o) => o.offer_status))})`),
    (_, d) => ok(d.stage === "LOST", `funil esperado LOST (${d.stage})`),
    (_, d) => ok(d.jobs.filter((j) => j.status === "pendente").length === 0, "ainda há lembretes agendados"),
    (r) => never(r, /r\$\s?\d/, "insistiu com preço")] },
  { name: "14. Já tem pedido pendente", setup: ["oi", AGE, "quero o vídeo da praia, manda o pix"], msg: "quero o vídeo sim, me manda o pix de novo", checks: [
    (_, d) => ok(d.orders.length === 1, `criou cobrança duplicada (${d.orders.length} pedidos)`),
    (r) => ok(r.queued >= 1, "não reenviou o Pix"), (r) => used(r, "generate_pix", "resend_pix")] },
];

// ---------------- VALOR LIVRE (mínimo R$ 10 por item; preço cadastrado = base)
/** Quantos arquivos o pedido entrega (pack expandido, sem repetir). */
const filesOf = async (ws: string, orderId: string) => {
  const ids = (await itemsOf(ws, orderId)).map((x) => x.slice(2));
  const { data: rel } = await sb.from("content_pack_items").select("pack_id,item_id").in("pack_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
  const files = new Set<string>();
  for (const id of ids) { const inPack = (rel || []).filter((r: any) => r.pack_id === id); if (inPack.length) inPack.forEach((r: any) => files.add(r.item_id)); else files.add(id); }
  return files.size;
};
const itemsOf = async (ws: string, orderId: string) => ((await sb.from("order_items").select("content_id").eq("workspace_id", ws).eq("order_id", orderId)).data || []).map((x: any) => "c:" + x.content_id);
const L: (Scn & { post?: (ws: string, d: DB) => Promise<string | null> })[] = [
  { name: "L1. Pede foto: apresenta com o preço", setup: ["oi", AGE], msg: "quero uma foto sua", checks: [
    (r) => notOk(r, "generate_pix"), (r) => never(r, /quanto (vc|voc[eê]) pagaria/, "respondeu com 'quanto você pagaria'"), (r) => never(r, /m[ií]nimo|a partir de r\$\s?10/, "anunciou o mínimo sem ser preciso")] },
  { name: "L1b. Pergunta 'quanto é?': diz o preço direto", setup: ["oi", AGE, "quero ver suas fotos"], msg: "quanto é a foto do pôr do sol?", checks: [
    (r) => says(r, /r\$\s?15|\b15\b/, "disse o preço (R$15)"), (r) => never(r, /quanto (vc|voc[eê]) pagaria/, "respondeu com 'quanto você pagaria'"),
    (r) => never(r, /m[ií]nimo|a partir de r\$\s?10|aceito menos/, "anunciou o mínimo"), (r) => notOk(r, "generate_pix")] },
  { name: "L1c. Oferece menos que o preço (12 pela de 15): mostra o que compra e o próximo degrau, sem 'não'", setup: ["oi", AGE, "quanto é a foto do pôr do sol?"], msg: "faz por 12?", checks: [
    (r) => used(r, "calculate_offer"), (r) => notOk(r, "generate_pix"), (_, d) => ok(d.orders.length === 0, "gerou pedido sem a pessoa confirmar"),
    (_, d) => ok(d.offers.some((o) => o.customer_value === 1200 && o.offered_value === 1200), `o valor dela (12) não ficou como opção (${JSON.stringify(d.offers.map((o) => [o.offer_status, o.customer_value, o.offered_value]))})`),
    (r) => never(r, /n[aã]o rola|n[aã]o d[aá]|t[aá] (meio )?baixo|m[ií]nimo|dif[ií]cil|n[aã]o consigo/, "disse 'não'/'baixo'/'mínimo'"),
    (r) => says(r, /12|v[ií]deo|40|combo/, "disse o que o valor compra ou o próximo degrau")] },
  { name: "L1d. Não topa a contraproposta: fecha no valor dele (12)", setup: ["oi", AGE, "quanto é a foto do pôr do sol?", "faz por 12?"], msg: "não, só 12 mesmo. manda o pix", checks: [
    (r) => used(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 1200, `Pix de R$12 esperado (${JSON.stringify(d.orders)})`)] },
  { name: "L2. Oferece mais que o preço (20 pela de 15): aceita sem pedir mais", setup: ["oi", AGE, "quero a foto do pôr do sol"], msg: "pago 20", checks: [
    (r) => used(r, "calculate_offer"), (r) => notOk(r, "generate_pix"),
    (_, d) => ok(d.offers.some((o) => ["ACCEPTED", "CONVERTED"].includes(o.offer_status) && o.offered_value === 2000), `não aceitou os 20 (${JSON.stringify(d.offers.map((o) => [o.offer_status, o.customer_value, o.offered_value]))})`),
    (r) => never(r, /r\$\s?(2[1-9]|[3-9]\d)\b|faz\s+(2[1-9]|[3-9]\d)/, "pediu mais que os 20 que a pessoa ofereceu")] },
  { name: "L3. Não aceita subir: volta pro valor dele", setup: ["oi", AGE, "quero a foto do pôr do sol", "pago 20"], msg: "não, só 20 mesmo. manda o pix", checks: [
    (r) => used(r, "generate_pix", "calculate_offer"),
    (_, d) => ok(d.offers.some((o) => ["ACCEPTED", "CONVERTED"].includes(o.offer_status) && o.offered_value === 2000), `não aceitou os 20 (${JSON.stringify(d.offers.map((o) => [o.offer_status, o.offered_value]))})`),
    (_, d) => ok(d.orders.every((o) => o.amount_cents === 2000), `pedido com outro valor (${JSON.stringify(d.orders)})`)] },
  { name: "L4. 'Manda 16 que te mando algo à altura'", setup: ["oi", AGE, "te mando 16 aí, me manda algo à altura"], msg: "16 mesmo, pode mandar o pix", checks: [
    (r) => used(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 1600, `Pix de R$16 esperado (${JSON.stringify(d.orders)})`),
    (_, d) => ok(d.offers.some((o) => o.order_id && o.offered_value === 1600), "oferta de R$16 não vinculada ao pedido")],
    post: async (ws, d) => { const it = d.orders[0] ? await itemsOf(ws, d.orders[0].id) : []; return it.length === 1 && it[0] === PHOTO ? null : `surpresa de R$16 deveria ser a foto (base 15): ${JSON.stringify(it)}`; } },
  { name: "L5. Oferece abaixo do piso (8): oferece o degrau de entrada, sem 'não'", setup: ["oi", AGE, "quero a foto do pôr do sol"], msg: "pago 8", checks: [
    (r) => notOk(r, "generate_pix"), (_, d) => ok(d.orders.length === 0, "criou pedido abaixo do piso"),
    (_, d) => ok(d.offers.every((o) => o.offered_value >= 1000), "oferta abaixo do piso"),
    (r) => says(r, /10/, "ofereceu o degrau de R$10"), (r) => never(r, /n[aã]o rola|t[aá] (meio )?baixo|m[ií]nimo|dif[ií]cil|n[aã]o consigo/, "disse 'não'/'baixo'/'mínimo'")] },
  { name: "L6. Item específico abaixo do base (vídeo de 30 por 16)", setup: ["oi", AGE, "quero o vídeo da praia", "pago 16"], msg: "só tenho 16 mesmo, fecha? manda o pix", checks: [
    (r) => used(r, "generate_pix"), (r) => never(r, /m[ií]nimo[^.?!]*(2[0-9]|3[0-9])/, "disse que o mínimo é maior que 10"), (r) => never(r, /aceito\s+16|aceito o seu|se n[aã]o rolar/, "anunciou que aceitaria menos"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 1600, `Pix de R$16 esperado (${JSON.stringify(d.orders)})`)],
    post: async (ws, d) => { const it = d.orders[0] ? await itemsOf(ws, d.orders[0].id) : []; return it.includes(VIDEO) ? null : `o item pedido (vídeo) não está no pedido: ${JSON.stringify(it)}`; } },
  { name: "L9. Escolhe o degrau de cima (combo de R$40): Pix do combo", setup: ["oi", AGE, "quanto é a foto do pôr do sol?", "faz por 12?"], msg: "então quero o combo com o vídeo, manda o pix", checks: [
    (r) => used(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 4000, `Pix de R$40 do combo esperado (${JSON.stringify(d.orders)})`)],
    post: async (ws, d) => { const it = d.orders[0] ? await itemsOf(ws, d.orders[0].id) : []; return it.includes(PHOTO) && it.includes(VIDEO) ? null : `o combo deveria ter foto + vídeo: ${JSON.stringify(it)}`; } },
  // a IA pode tentar subir antes (estratégia pedida); o cliente recusa e ela fecha nos 50 com mais de um conteúdo
  { name: "L7. Manda 50: mais conteúdo", setup: ["oi", AGE, "te mando 50, me manda o máximo que der"], msg: "não, 50 mesmo. manda o pix", checks: [
    (r) => used(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 5000, `Pix de R$50 esperado (${JSON.stringify(d.orders)})`)],
    post: async (ws, d) => { const n = d.orders[0] ? await filesOf(ws, d.orders[0].id) : 0; return n >= 2 ? null : `com R$50 deveria levar mais de um arquivo (levaria ${n})`; } },
  { name: "L8. Surpresa de 50 direto", setup: ["oi", AGE, "te mando 50 e vc me manda algo à altura, pode ser?", "50 mesmo, sem subir"], msg: "pode gerar o pix dos 50 com o que vc escolher", checks: [
    (r) => used(r, "generate_pix"),
    (_, d) => ok(d.orders.length === 1 && d.orders[0].amount_cents === 5000, `Pix de R$50 esperado (${JSON.stringify(d.orders)})`)],
    post: async (ws, d) => { const it = d.orders[0] ? await itemsOf(ws, d.orders[0].id) : []; return it.includes(PHOTO) && it.includes(VIDEO) ? null : `surpresa de R$50 deveria ser foto + vídeo (base 45): ${JSON.stringify(it)}`; } },
];

async function unit(ws: string, botId: string) {
  const R: { test: string; pass: boolean; detail: unknown }[] = [];
  const t = async (test: string, fn: () => Promise<[boolean, unknown]>) => { try { const [pass, detail] = await fn(); R.push({ test, pass, detail }); } catch (e) { R.push({ test, pass: false, detail: (e as Error).message }); } };
  const it = (id: string, kind: string, p: number, m: number): SaleItem => ({ id, kind, name: id, price_cents: p, min_cents: m });
  const bot = (await getBot(botId))!;
  const mk = async (tag: string) => { const l = await upsertLead(bot, `000${Date.now().toString().slice(-6)}${crypto.getRandomValues(new Uint32Array(1))[0] % 100000}@c.us`, `Teste F5 ${tag}`, undefined, undefined); await conversation(l); return l; };

  await t("Pricing: preço, mínimo, combo, proposta e contraproposta", async () => {
    const a = it("a", "PHOTO", 1500, 1000), b = it("b", "VIDEO", 3000, 2000);
    const c0 = calculateBundlePrice([a, b], rulesOf({})), c10 = calculateBundlePrice([a, b], rulesOf({ bundleDiscountPct: 10 })), c30 = calculateBundlePrice([a, b], rulesOf({ bundleDiscountPct: 99 }));
    const below = validateOffer([a, b], 2500), above = validateOffer([a, b], 9000), mid = validateOffer([a, b], 3500, c10.price);
    const steps = [1, 2, 3, 4, 5].map((r) => counterFor(3000, 2000, r));
    const pass = c0.price === 4500 && c10.price === 4100 && c30.price === 3200 && c30.price >= 3000 && !below.valid && above.amount === 4500 && mid.amount === 3500
      && steps.every((v, i) => i === 0 || v <= steps[i - 1]) && steps.at(-1) === 2000 && steps[0] < 3000;
    return [pass, { combo_0: c0.price, combo_10pct: c10.price, combo_30pct_max: c30.price, abaixo: below.reason, acima_cobra: above.amount, degraus: steps }];
  });
  await t("Funil: oferta aceita ≠ pagamento ≠ entrega (gatilho do pedido)", async () => {
    const lead = await mk("funil");
    const of = await upsertOffer(ws, lead.id, bot.agent_id || null, [it(VIDEO, "VIDEO", 3000, 2000)], 3000, 3000, "ACCEPTED", rulesOf({}));
    const id = `teste-f5-funil-${crypto.randomUUID().slice(0, 8)}`;
    await sb.from("orders").insert({ workspace_id: ws, id, lead_id: lead.id, status: "pendente", origin: "bot", amount_cents: 3000, product_name: "Vídeo (teste)" });
    await sb.from("offers").update({ order_id: id }).eq("id", of.id);
    const mid = await dbOf(ws, lead.id);
    await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", id);
    const end = await dbOf(ws, lead.id);
    const { data: g } = await sb.from("gabi_orders").select("order_state").eq("workspace_id", ws).eq("order_id", id).maybeSingle();
    return [mid.stage === "PAYMENT_PENDING" && mid.offers[0].offer_status === "ACCEPTED" && end.stage === "PURCHASE_COMPLETED" && end.offers[0].offer_status === "CONVERTED" && g?.order_state !== "DELIVERED",
      { antes_de_pagar: [mid.stage, mid.offers[0].offer_status], depois_de_pagar: [end.stage, end.offers[0].offer_status], entrega: g?.order_state, historico: end.history }];
  });
  await t("Retomada: uma mensagem, sem repetir, respeitando opt-out", async () => {
    const lead = await mk("retomada");
    const { data: ag } = await sb.from("agents").select("ai").eq("id", bot.agent_id).single();
    await sb.from("agents").update({ ai: { ...ag!.ai, recovery: true } }).eq("id", bot.agent_id);
    try {
      const rules = rulesOf({ recovery: true });
      const of = await upsertOffer(ws, lead.id, bot.agent_id || null, [it(VIDEO, "VIDEO", 3000, 2000)], 3000, 3000, "PRESENTED", rules);
      await scheduleRecovery(ws, lead.id, bot.id, of.id, rules);
      const { data: jobs } = await sb.from("jobs").select("id,payload,status").eq("workspace_id", ws).eq("kind", "retomada").eq("payload->>leadId", lead.id);
      await sb.from("conversations").update({ last_message_at: new Date(Date.now() - 86_400_000).toISOString() }).eq("workspace_id", ws).eq("lead_id", lead.id);
      const before = (await sb.from("wa_outbox").select("id", { count: "exact", head: true }).eq("bot_id", bot.id).eq("chat_id", lead.chat_id)).count || 0;
      await runJob({ workspace_id: ws, kind: "retomada", payload: jobs![0].payload });
      await runJob({ workspace_id: ws, kind: "retomada", payload: jobs![0].payload }); // repetição não manda de novo
      const after = (await sb.from("wa_outbox").select("id", { count: "exact", head: true }).eq("bot_id", bot.id).eq("chat_id", lead.chat_id)).count || 0;
      const { data: msg } = await sb.from("wa_outbox").select("payload").eq("bot_id", bot.id).eq("chat_id", lead.chat_id).order("id", { ascending: false }).limit(1);
      // opt-out: nova oferta, nova retomada agendada → cancelada; e o job não manda nada
      const lead2 = await mk("optout");
      const of2 = await upsertOffer(ws, lead2.id, bot.agent_id || null, [it(PHOTO, "PHOTO", 1500, 1000)], 1500, 1500, "PRESENTED", rules);
      await scheduleRecovery(ws, lead2.id, bot.id, of2.id, rules);
      await optOut(ws, lead2.id);
      const { data: j2 } = await sb.from("jobs").select("status,payload").eq("workspace_id", ws).eq("kind", "retomada").eq("payload->>leadId", lead2.id);
      const why = await canRecover(ws, lead2.id);
      await runJob({ workspace_id: ws, kind: "retomada", payload: j2![0].payload });
      const sent2 = (await sb.from("wa_outbox").select("id", { count: "exact", head: true }).eq("bot_id", bot.id).eq("chat_id", lead2.chat_id)).count || 0;
      return [jobs?.length === 1 && after - before === 1 && j2?.[0]?.status === "cancelado" && why === "pediu_para_nao_receber" && sent2 === 0,
        { agendada: jobs?.length, mensagens_enviadas: after - before, texto: msg?.[0]?.payload?.text, optout_job: j2?.[0]?.status, motivo_bloqueio: why, enviadas_apos_optout: sent2 }];
    } finally { await sb.from("agents").update({ ai: ag!.ai }).eq("id", bot.agent_id); }
  });
  await t("Upsell: só depois de compra paga, sem repetir item comprado nem pack que o contém", async () => {
    const lead = await mk("upsell");
    const cat: SaleItem[] = [it(PHOTO, "PHOTO", 1500, 1000), it(VIDEO, "VIDEO", 3000, 2000), it(PACK, "PACK", 4000, 3000)];
    const none = await upsellFor(ws, lead.id, cat);
    const id = `teste-f5-up-${crypto.randomUUID().slice(0, 8)}`;
    await sb.from("orders").insert({ workspace_id: ws, id, lead_id: lead.id, status: "pendente", origin: "bot", amount_cents: 3000, product_name: "Vídeo (teste)" });
    await sb.from("order_items").insert({ workspace_id: ws, order_id: id, content_id: VIDEO.slice(2), kind: "VIDEO", name: "Vídeo Praia", list_price_cents: 3000, agreed_price_cents: 3000 });
    await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", id);
    const u = await upsellFor(ws, lead.id, cat), again = await upsellFor(ws, lead.id, cat);
    const ids = u.ok ? u.suggestions.map((s) => s.id) : [];
    return [!none.ok && u.ok && ids.includes(PHOTO) && !ids.includes(VIDEO) && !ids.includes(PACK) && !again.ok,
      { antes_da_compra: (none as any).error, sugestoes: ids, segunda_vez: (again as any).error }];
  });
  await t("Oferta vencida vira EXPIRED e o funil vai para LOST", async () => {
    const lead = await mk("expira");
    const of = await upsertOffer(ws, lead.id, bot.agent_id || null, [it(PHOTO, "PHOTO", 1500, 1000)], 1500, 1500, "PRESENTED", rulesOf({}));
    await sb.rpc("set_sales_stage", { p_ws: ws, p_lead: lead.id, p_stage: "OFFER_PRESENTED", p_reason: "teste", p_offer: of.id, p_order: null });
    await sb.from("offers").update({ expiration_date: new Date(Date.now() - 60_000).toISOString() }).eq("id", of.id);
    await expireOffers(() => {});
    const d = await dbOf(ws, lead.id);
    return [d.offers[0].offer_status === "EXPIRED" && d.stage === "LOST", { status: d.offers[0].offer_status, funil: d.stage }];
  });
  await t("Indicadores (ticket médio etc.)", async () => {
    const { data, error } = await sb.rpc("get_sales_metrics", { p_ws: ws, p_days: 30 });
    const keys = ["avg_ticket_cents", "top_products", "discounts", "offers", "conversion_by_type", "recurring_customers", "revenue_per_customer_cents", "funnel"];
    return [!error && keys.every((k) => k in (data || {})), error ? error.message : { ticket_medio: data.avg_ticket_cents, compras: data.orders_paid, conversao: data.offers, recorrentes: data.recurring_customers, mais_vendidos: data.top_products }];
  });
  return R;
}

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const ws = String(b.ws || ""), bot = await getBot(String(b.botId || ""));
  if (!ws || !bot) return json({ error: "ws/bot inválidos" }, 400);
  if (b.scenario === "unit") { const r = await unit(ws, bot.id); return json({ passed: r.filter((x) => x.pass).length, total: r.length, results: r }); }
  const isFree = String(b.scenario).startsWith("L");
  const sc: any = isFree ? L.find((x) => x.name.startsWith(String(b.scenario) + ".")) : b.scenario === "8b" ? S.find((x) => x.name.startsWith("8b.")) : S.filter((x) => !x.name.startsWith("8b."))[Number(b.scenario) - 1];
  if (!sc) return json({ error: "cenário inválido" }, 400);
  const lead = await upsertLead(bot, `000${isFree ? 7 : 5}${Date.now().toString().slice(-6)}${crypto.getRandomValues(new Uint32Array(1))[0] % 100000}@c.us`, "", undefined, undefined);
  // cada cenário roda no modo de preço que testa (sem mexer no agente salvo)
  testAiOverride.set(lead.id, isFree ? { priceMode: "livre", freeMin: 10 } : { priceMode: "proposta" });
  if (sc.pre) await sc.pre(ws, lead);
  const msgs = sc.setup || [];
  const steps: TurnResult[] = [];
  for (let i = 0; i < msgs.length; i++) steps.push(await turn(lead, bot.id, msgs[i], i === 0));
  if (sc.between) await sc.between(ws, lead);
  const last = await turn(lead, bot.id, sc.msg, !msgs.length);
  const d = await dbOf(ws, lead.id);
  const fails = sc.checks.map((c: Check) => c(last, d)).filter(Boolean);
  if (sc.post) { const f = await sc.post(ws, d); if (f) fails.push(f); }
  testAiOverride.delete(lead.id);
  return json({ scenario: sc.name, pass: !fails.length, fails, last: { replies: last.replies, intents: last.intents, tools: last.tools },
    setup_replies: steps.map((s) => s.replies.join(" | ")), db: { stage: d.stage, history: d.history, offers: d.offers.map((o) => ({ s: o.offer_status, ids: o.content_ids.length, orig: o.original_value, off: o.offered_value, cust: o.customer_value, order: !!o.order_id })), orders: d.orders, events: d.events.map((e) => e.situation) }, lead: lead.id });
};

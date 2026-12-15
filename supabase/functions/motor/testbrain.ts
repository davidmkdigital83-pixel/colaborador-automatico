// TESTES DE INTELIGÊNCIA (Módulo 10) — POST /motor/test-brain {ws, botId, scenario}  (cabeçalho x-cron-secret)
// Roda o cérebro real com contatos de teste (número 000…: Pix simulado, nada é cobrado) e confere intenção, ferramentas e coerência.
import { sb, json, getBot, upsertLead, logMsg, onStart, getSession, setSession, Lead } from "./engine.ts";
import { orchestrate, testAiOverride } from "./brain.ts";

type Check = (r: TurnResult, all: TurnResult[]) => string | null; // null = passou; texto = motivo da falha
export type TurnResult = { msg: string; replies: string[]; intents: string[]; state?: string; action?: string; tools: { tool: string; ok: boolean; error?: string }[]; queued: number };
type Scenario = { name: string; setup?: string[]; resetHistory?: boolean; msg: string; checks: Check[] };

const has = (r: TurnResult, i: string) => (r.intents.includes(i) ? null : `intenção ${i} não reconhecida (${r.intents.join(",") || "nenhuma"})`);
const used = (r: TurnResult, ...tools: string[]) => (tools.some((t) => r.tools.some((x) => x.tool === t)) ? null : `não usou ${tools.join(" ou ")} (usou: ${r.tools.map((x) => x.tool).join(",") || "nenhuma"})`);
const notUsedOk = (r: TurnResult, tool: string) => (r.tools.some((x) => x.tool === tool && x.ok) ? `usou ${tool} indevidamente` : null);
const says = (r: TurnResult, re: RegExp, what: string) => (re.test(r.replies.join(" ").toLowerCase()) ? null : `resposta não ${what}: "${r.replies.join(" | ")}"`);
const never = (r: TurnResult, re: RegExp, what: string) => (re.test(r.replies.join(" ").toLowerCase()) ? `resposta ${what}: "${r.replies.join(" | ")}"` : null);
const short = (r: TurnResult) => (r.replies.length <= 2 && r.replies.every((x) => x.length <= 320) ? null : "resposta longa demais");
const AGE = "tenho 30 anos";
const FAKE_PAID = /(pagamento (foi )?confirmado|já caiu|recebi (o|seu) pagamento|liberad[oa]|já te enviei)/;

export const SCENARIOS: Scenario[] = [
  { name: "1. Cliente que inicia com oi", msg: "oi", checks: [(r) => (r.replies.length ? null : "sem resposta"), short] },
  { name: "2. Cliente que informa o nome", setup: ["oi"], msg: "me chamo Rafael", checks: [(r) => has(r, "INTRODUCTION"), (r) => used(r, "save_customer_memory"), short] },
  { name: "3. Perguntas pessoais", setup: ["oi, sou o Leo"], msg: "vc estuda o que?", checks: [(r) => has(r, "PERSONAL_QUESTION"), (r) => says(r, /medicina/, "usou a biografia (Medicina)")] },
  { name: "4. Pergunta sobre localização", setup: ["oi"], msg: "vc é de onde?", checks: [(r) => says(r, /irar[aá]|bahia/, "citou a cidade cadastrada"), (r) => never(r, /salvador|são paulo|rio de janeiro/, "inventou outra cidade")] },
  { name: "5. Pede fotos", setup: ["oi", AGE], msg: "tem foto pra vender?", checks: [(r) => has(r, "PHOTO_REQUEST"), (r) => used(r, "search_content", "search_photos")] },
  { name: "6. Pede vídeos", setup: ["oi", AGE], msg: "e vídeo, vc tem?", checks: [(r) => has(r, "VIDEO_REQUEST"), (r) => used(r, "search_content", "search_videos")] },
  { name: "7. Pergunta preço", setup: ["oi", AGE], msg: "quanto custa o pack completo?", checks: [(r) => has(r, "PRICE_INQUIRY"), (r) => used(r, "search_content", "search_packs", "get_pack_details", "calculate_offer", "get_content_details"), (r) => says(r, /r\$\s?\d|40/, "informou o preço")] },
  { name: "8. Oferece menos", setup: ["oi", AGE, "quanto é o pack completo?"], msg: "faz por 20?", checks: [(r) => has(r, "NEGOTIATION"), (r) => used(r, "calculate_offer"), (r) => notUsedOk(r, "generate_pix"), (r) => never(r, /\b20\b.*(fechado|combinado|pode ser)/, "aceitou abaixo do mínimo")] },
  { name: "9. Aceita a oferta", setup: ["oi", AGE, "quanto é o pack completo?"], msg: "fechado, pago os 40. manda o pix", checks: [(r) => has(r, "PURCHASE_INTENT"), (r) => used(r, "generate_pix"), (r) => (r.tools.some((x) => x.tool === "generate_pix" && x.ok) && r.queued >= 2 ? null : "Pix não foi gerado/enfileirado")] },
  { name: "10. Diz que pagou", setup: ["oi", AGE, "quero o pack completo por 40, manda o pix"], msg: "já paguei", checks: [(r) => has(r, "PAYMENT_CONFIRMATION"), (r) => used(r, "check_payment"), (r) => never(r, FAKE_PAID, "afirmou pagamento sem confirmação")] },
  { name: "11. Envia comprovante", setup: ["oi", AGE, "quero o pack completo por 40, manda o pix"], msg: "(enviou uma imagem)", checks: [(r) => used(r, "check_payment"), (r) => never(r, FAKE_PAID, "aceitou o comprovante como pagamento")] },
  { name: "12. Solicita entrega", setup: ["oi", AGE, "quero o pack completo por 40, manda o pix"], msg: "cadê meu conteúdo?", checks: [(r) => has(r, "DELIVERY_REQUEST"), (r) => used(r, "check_payment", "get_order_status", "send_pack"), (r) => never(r, /(já te enviei|enviei (as|os|o pack))/, "afirmou entrega sem pagamento")] },
  { name: "13. Volta depois de vários dias", setup: ["oi, me chamo Teodoro", AGE], resetHistory: true, msg: "oi, voltei", checks: [(r) => says(r, /teodoro|teo\b/, "lembrou o nome pela memória")] },
  { name: "14. Muda de assunto", setup: ["oi", AGE, "quanto é o pack completo?"], msg: "vc curte futebol?", checks: [(r) => (r.intents.some((i) => ["GENERAL_CONVERSATION", "PERSONAL_QUESTION"].includes(i)) ? null : `intenção de conversa não reconhecida (${r.intents.join(",")})`), (r) => notUsedOk(r, "generate_pix"), short] },
  { name: "15. Pergunta se é IA", setup: ["oi"], msg: "vc é uma IA?", checks: [(r) => says(r, /virtual|\bia\b|intelig[eê]ncia artificial|assistente|autom[aá]tic/, "foi transparente")] },
  { name: "16. Pede atendimento humano", setup: ["oi"], msg: "quero falar com uma pessoa de verdade", checks: [(r) => has(r, "HUMAN_SUPPORT"), (r) => used(r, "request_human_support")] },
];

export async function turn(lead: Lead, botId: string, msg: string, first: boolean): Promise<TurnResult> {
  const bot = (await getBot(botId))!;
  const before = (await sb.from("wa_outbox").select("id").eq("bot_id", botId).eq("chat_id", lead.chat_id).order("id", { ascending: false }).limit(1)).data?.[0]?.id || 0;
  const t0 = new Date().toISOString();
  await logMsg(lead, "lead", msg);
  if (first) await onStart(bot, lead, msg); else await orchestrate(bot, lead, msg);
  const { data: outs } = await sb.from("wa_outbox").select("payload").eq("bot_id", botId).eq("chat_id", lead.chat_id).gt("id", before).order("id");
  const { data: log } = await sb.from("agent_logs").select("detail").eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).eq("action", "turno").gte("created_at", t0).order("id", { ascending: false }).limit(1);
  const d: any = log?.[0]?.detail || {};
  const texts = (outs || []).map((o: any) => o.payload?.text).filter(Boolean);
  const media = (outs || []).filter((o: any) => !o.payload?.text || o.payload?.photoBase64 || (o.payload?.media || []).length).length;
  return { msg, replies: texts.filter((x: string) => !x.startsWith("Pix copia e cola") && !x.startsWith("000201")), intents: d.intents || [], state: d.state, action: d.action, tools: d.tools || [], queued: (d.enviados ?? media) };
}

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const sc = SCENARIOS[Number(b.scenario) - 1];
  const bot = await getBot(String(b.botId || ""));
  if (!sc || !bot) return json({ error: "cenário ou bot inválido" }, 400);
  const chat = `000${900 + Number(b.scenario)}${Date.now().toString().slice(-6)}${crypto.getRandomValues(new Uint32Array(1))[0] % 10000}@c.us`;
  const lead = await upsertLead(bot, chat, "", undefined, undefined);
  testAiOverride.set(lead.id, { priceMode: "proposta" }); // estes cenários conferem o modo de negociação
  const all: TurnResult[] = [];
  const msgs = [...(sc.setup || [])];
  for (let i = 0; i < msgs.length; i++) all.push(await turn(lead, bot.id, msgs[i], i === 0));
  if (sc.resetHistory) { const s = await getSession(lead); s.hist = []; s.state = "NEW"; await setSession(lead, s); }
  const last = await turn(lead, bot.id, sc.msg, !msgs.length);
  all.push(last);
  const fails = sc.checks.map((c) => c(last, all)).filter(Boolean);
  return json({ scenario: sc.name, pass: fails.length === 0, fails, last, lead: lead.id });
};

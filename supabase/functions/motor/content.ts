// Gabi AI — inventário (FOTO / VÍDEO / PACK), prévias, itens do pedido e entrega automática.
// Usa o armazenamento privado "conteudo": arquivos só saem por link assinado, gerado depois do pagamento.
import { sb, tgCall, evo, logMsg, Bot, Lead } from "./engine.ts";
import { PriceItem, splitAgreed } from "./pricing.ts";
import { signFile } from "./catalog.ts";

export type Content = { id: string; kind: "PHOTO" | "VIDEO" | "PACK"; name: string; description: string | null; storage_path: string | null;
  mime: string | null; price_cents: number; min_price_cents: number; is_preview: boolean; agent_id: string | null; files?: number };

const BUCKET = "conteudo";
const LINK_SECONDS = 30 * 60;

// ---------------------------------------------------------------- consultas (search_content / get_content_details)
export async function searchContent(ws: string, agentId: string | null, f: { kind?: string; maxPrice?: number; preview?: boolean } = {}) {
  let q = sb.from("contents").select("id,kind,name,description,storage_path,mime,price_cents,min_price_cents,is_preview,agent_id")
    .eq("workspace_id", ws).eq("status", "ativo").eq("available", true).eq("is_preview", !!f.preview);
  if (f.kind) q = q.eq("kind", f.kind);
  if (f.maxPrice) q = q.lte("price_cents", f.maxPrice);
  const { data } = await q.order("price_cents").limit(60);
  const list = ((data || []) as Content[]).filter((c) => !c.agent_id || !agentId || c.agent_id === agentId);
  const packs = list.filter((c) => c.kind === "PACK").map((c) => c.id);
  if (packs.length) {
    const { data: items } = await sb.from("content_pack_items").select("pack_id").in("pack_id", packs);
    const n: Record<string, number> = {};
    for (const i of items || []) n[i.pack_id] = (n[i.pack_id] || 0) + 1;
    for (const c of list) if (c.kind === "PACK") c.files = n[c.id] || 0;
  }
  return list.filter((c) => c.kind !== "PACK" || (c.files || 0) > 0); // pack vazio não é oferecido
}
export async function getContentDetails(ws: string, id: string) {
  const { data } = await sb.from("contents").select("*").eq("workspace_id", ws).eq("id", id).maybeSingle();
  return data as Content | null;
}
export const asPriceItem = (c: Content): PriceItem => ({ id: "c:" + c.id, name: c.name, price_cents: c.price_cents, min_cents: c.min_price_cents });
const KIND = { PHOTO: "foto", VIDEO: "vídeo", PACK: "pack" } as const;
export function inventoryLines(list: Content[], brl: (c: number) => string) {
  return list.map((c) => `c:${c.id} | ${KIND[c.kind]} | ${c.name} | preço ${brl(c.price_cents)} | mínimo secreto ${brl(c.min_price_cents)}${c.kind === "PACK" ? ` | ${c.files} arquivos` : ""}${c.description ? ` | ${c.description}` : ""}`);
}

// ---------------------------------------------------------------- arquivos
export async function signedUrl(path: string) {
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
  if (error || !data?.signedUrl) throw new Error("link do arquivo: " + (error?.message || "falhou"));
  return data.signedUrl;
}
const mediaType = (c: Content) => (c.kind === "VIDEO" ? "video" : c.mime?.startsWith("video") ? "video" : "foto");

/** Próxima prévia grátis ainda não enviada para este cliente (só itens marcados como prévia). */
export async function nextPreview(ws: string, agentId: string | null, sent: string[]) {
  const list = await searchContent(ws, agentId, { preview: true });
  const c = list.find((x) => x.storage_path && !sent.includes("c:" + x.id));
  if (!c) return null;
  return { key: "c:" + c.id, name: c.name, media: { url: await signedUrl(c.storage_path!), type: mediaType(c) } };
}

/** Arquivos que um conteúdo entrega: FOTO/VÍDEO = ele mesmo; PACK = todos os itens vinculados. */
async function filesOf(ws: string, c: Content): Promise<Content[]> {
  if (c.kind !== "PACK") return c.storage_path ? [c] : [];
  const { data: items } = await sb.from("content_pack_items").select("item_id,position").eq("workspace_id", ws).eq("pack_id", c.id).order("position");
  const ids = (items || []).map((i) => i.item_id);
  if (!ids.length) return [];
  const { data } = await sb.from("contents").select("*").eq("workspace_id", ws).in("id", ids);
  const byId = new Map((data || []).map((x: any) => [x.id, x]));
  return ids.map((id) => byId.get(id)).filter((x: any) => x?.storage_path) as Content[];
}

// ---------------------------------------------------------------- pedido (create_order)
export async function saveOrderItems(ws: string, orderId: string, resolved: { id: string; name: string; kind: string; price_cents: number }[], total: number) {
  const parts = splitAgreed(resolved.map((r) => ({ id: r.id, price_cents: r.price_cents, min_cents: 1 })), total);
  const rows = resolved.map((r, i) => ({
    workspace_id: ws, order_id: orderId, content_id: r.id.startsWith("c:") ? r.id.slice(2) : null, product_id: r.id.startsWith("c:") ? null : r.id,
    kind: r.kind, name: r.name, list_price_cents: r.price_cents, agreed_price_cents: parts[i],
  }));
  if (rows.length) await sb.from("order_items").insert(rows);
}

// ---------------------------------------------------------------- entrega (send_photo / send_video / send_pack)
/** Cria um registro por arquivo comprado (idempotente: nunca duplica). */
export async function prepareDeliveries(ws: string, orderId: string, leadId: string) {
  const { data: items } = await sb.from("order_items").select("content_id").eq("workspace_id", ws).eq("order_id", orderId).not("content_id", "is", null);
  let n = 0;
  for (const it of items || []) {
    const c = await getContentDetails(ws, it.content_id);
    if (!c) continue;
    for (const f of await filesOf(ws, c)) {
      const { error } = await sb.from("deliveries").insert({ workspace_id: ws, order_id: orderId, lead_id: leadId, content_id: f.id });
      if (!error) n++;
    }
  }
  return n;
}

async function deliverOne(bot: Bot, lead: Lead, c: Content, deliveryId: string, orderId: string): Promise<string | null> {
  // Storage Manager: confere existência, gera link temporário e registra o acesso
  const s = await signFile(bot.workspace_id, c.storage_path!, { content_id: c.id, lead_id: lead.id, order_id: orderId, purpose: "delivery" });
  if (!s.ok) throw new Error(s.error === "arquivo_ausente" ? "arquivo não existe mais no armazenamento" : s.error);
  const url = s.url;
  const t = mediaType(c);
  if (bot.platform === "telegram") {
    const method = t === "video" ? "sendVideo" : "sendPhoto";
    const r = await tgCall(bot, method, { chat_id: lead.chat_id, [t === "video" ? "video" : "photo"]: url, protect_content: true });
    if (!r?.ok) throw new Error("Telegram: " + (r?.description || "falhou"));
    return r.result?.message_id ? `tg:${lead.chat_id}:${r.result.message_id}` : null;
  } else if (bot.instance === "ext") {
    const { error } = await sb.from("wa_outbox").insert({ workspace_id: bot.workspace_id, bot_id: bot.id, chat_id: lead.chat_id, payload: { media: [{ url, type: t }], presence: "nenhum", deliveryId } });
    if (error) throw new Error("fila: " + error.message);
    return null; // o id da mensagem chega quando a extensão confirma o envio
  } else {
    const r = await evo(bot.workspace_id, `/message/sendMedia/${bot.instance}`, { number: lead.chat_id.replace(/@.*/, ""), mediatype: t === "video" ? "video" : "image", media: url });
    if (r?.error || r?.status >= 400) throw new Error("Evolution: " + JSON.stringify(r).slice(0, 150));
    return r?.key?.id || null;
  }
}

/** Envia o que estiver pendente (ou falhou com menos de 5 tentativas). Seguro para rodar de novo. */
export async function runDeliveries(ws: string, orderId: string, bot: Bot, lead: Lead) {
  // controle de aquisição: nada sai de pedido que não esteja pago
  const { data: ord } = await sb.from("orders").select("status").eq("workspace_id", ws).eq("id", orderId).maybeSingle();
  if (ord?.status !== "pago") {
    await sb.from("content_access_log").insert({ workspace_id: ws, lead_id: lead.id, order_id: orderId, purpose: "delivery", ok: false, reason: "pedido_nao_pago" });
    return { ok: 0, fail: 0 };
  }
  const { data: rows } = await sb.from("deliveries").select("id,content_id,attempts,status").eq("workspace_id", ws).eq("order_id", orderId)
    .in("status", ["pendente", "falhou"]).lt("attempts", 5).order("created_at");
  let ok = 0, fail = 0;
  for (const d of rows || []) {
    // trava: só um processo envia cada arquivo
    const { data: claimed } = await sb.from("deliveries").update({ status: "enviando", attempts: d.attempts + 1, updated_at: new Date().toISOString() })
      .eq("id", d.id).eq("status", d.status).select("id").maybeSingle();
    if (!claimed) continue;
    try {
      const c = await getContentDetails(ws, d.content_id);
      if (!c?.storage_path) throw new Error("arquivo não encontrado");
      const extId = await deliverOne(bot, lead, c, d.id, orderId);
      await sb.from("deliveries").update({ status: "enviado", sent_at: new Date().toISOString(), last_error: null, external_message_id: extId, updated_at: new Date().toISOString() }).eq("id", d.id);
      await logMsg(lead, "bot", `📎 ${c.name}`);
      ok++;
    } catch (e) {
      fail++;
      await sb.from("deliveries").update({ status: "falhou", last_error: String((e as Error).message).slice(0, 300), updated_at: new Date().toISOString() }).eq("id", d.id);
    }
  }
  await sb.from("agent_logs").insert({ workspace_id: ws, lead_id: lead.id, action: "entrega", ok: fail === 0, detail: { order_id: orderId, enviados: ok, falhas: fail } });
  return { ok, fail };
}

export async function agentLog(ws: string, leadId: string | null, agentId: string | null, action: string, ok: boolean, detail: Record<string, unknown>) {
  await sb.from("agent_logs").insert({ workspace_id: ws, lead_id: leadId, agent_id: agentId, action, ok, detail });
}

// ---------------------------------------------------------------- memória (get_customer_memory / save_customer_memory)
export async function getMemory(ws: string, leadId: string) {
  const { data } = await sb.rpc("get_customer_memory", { p_ws: ws, p_customer: leadId });
  return (data || {}) as Record<string, string>;
}
export async function saveMemory(ws: string, leadId: string, mem: Record<string, unknown>) {
  const { data, error } = await sb.rpc("save_customer_memory", { p_ws: ws, p_customer: leadId, p_data: mem || {} });
  if (error) console.error("memoria", error.message);
  return Number(data || 0);
}

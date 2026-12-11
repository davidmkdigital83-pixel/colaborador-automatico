// Gabi AI — inventário (FOTO / VÍDEO / PACK), prévias, itens do pedido e entrega automática.
// Usa o armazenamento privado "conteudo": arquivos só saem por link assinado, gerado depois do pagamento.
import { recall, remember } from "./memory.ts";
import { sb, tgCall, evo, logMsg, Bot, Lead } from "./engine.ts";
import { PriceItem, splitAgreed } from "./pricing.ts";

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

// ---------------------------------------------------------------- entrega: agora no Delivery Engine (delivery.ts)
/** Mantida por compatibilidade: garante a fila de entrega do pedido (o gatilho do banco já cria ao pagar). */
export async function prepareDeliveries(ws: string, orderId: string, leadId: string) {
  const { ensureQueued } = await import("./delivery.ts");
  return ensureQueued(ws, orderId, leadId);
}
/** Mantida por compatibilidade: entrega/continua a entrega pelo orquestrador (valida pagamento, destinatário e arquivos). */
export async function runDeliveries(ws: string, orderId: string, _bot: Bot, lead: Lead) {
  const { dispatchOrder } = await import("./delivery.ts");
  const r = await dispatchOrder(ws, orderId, { expectedLeadId: lead.id, source: "legacy" });
  const ok = r.files.filter((f) => ["ACCEPTED", "SENT", "DELIVERED", "READ"].includes(f.state)).length;
  const fail = r.files.filter((f) => f.state === "FAILED").length;
  await sb.from("agent_logs").insert({ workspace_id: ws, lead_id: lead.id, action: "entrega", ok: r.ok && fail === 0, detail: { order_id: orderId, aceitos_ou_enviados: ok, falhas: fail, motivo: r.reason || null } });
  return { ok, fail };
}

export async function agentLog(ws: string, leadId: string | null, agentId: string | null, action: string, ok: boolean, detail: Record<string, unknown>) {
  const trace_id = typeof detail?.trace_id === "string" ? detail.trace_id : null; // correlação (Fase 8)
  await sb.from("agent_logs").insert({ workspace_id: ws, lead_id: leadId, agent_id: agentId, action, ok, detail, trace_id });
}

// ---------------------------------------------------------------- memória (get_customer_memory / save_customer_memory)
export async function getMemory(ws: string, leadId: string) {
  return (await recall(ws, leadId)).values; // só itens válidos (temporários vencidos ficam de fora)
}
export async function saveMemory(ws: string, leadId: string, mem: Record<string, unknown>, source: "cliente_disse" | "ia" | "sistema" = "sistema", evidence?: string) {
  const r = await remember(ws, leadId, mem || {}, { source, evidence });
  if (r.rejected.length) console.log("memoria recusada", JSON.stringify(r.rejected));
  return r.saved.length;
}

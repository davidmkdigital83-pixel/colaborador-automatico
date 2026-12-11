// Gabi AI — Fase 4: Content Engine.
// Content Manager + Photo/Video/Pack Engines + Content Selector + Pricing + Preview + Storage Manager + Controle de aquisições.
// Regras: arquivos ficam no bucket privado "conteudo"; só saem por link assinado temporário, depois de validar permissão,
// existência e aquisição. O modelo de IA nunca recebe caminhos, chaves ou o preço mínimo.
import { sb } from "./engine.ts";

const BUCKET = "conteudo";
const LINK_SECONDS = 30 * 60;
export type Kind = "PHOTO" | "VIDEO" | "PACK";
export type Row = {
  id: string; workspace_id: string; agent_id: string | null; kind: Kind; name: string; description: string | null; storage_path: string | null;
  mime: string | null; price_cents: number; min_price_cents: number; promo_price_cents: number | null; promo_until: string | null;
  status: string; available: boolean; is_preview: boolean; duration_seconds: number | null; created_at: string; updated_at: string;
};
const COLS = "id,workspace_id,agent_id,kind,name,description,storage_path,mime,price_cents,min_price_cents,promo_price_cents,promo_until,status,available,is_preview,duration_seconds,created_at,updated_at";

// ============================================================ PRICING ENGINE
/** Preço vigente: promocional (se autorizado e dentro da validade) ou o original. O mínimo nunca muda por decisão da IA. */
export function priceOf(c: Pick<Row, "price_cents" | "min_price_cents" | "promo_price_cents" | "promo_until">, now = Date.now()) {
  const promo = c.promo_price_cents != null && (!c.promo_until || Date.parse(c.promo_until) > now) && c.promo_price_cents >= c.min_price_cents && c.promo_price_cents < c.price_cents
    ? c.promo_price_cents : null;
  return { original: c.price_cents, current: promo ?? c.price_cents, minimum: c.min_price_cents, promotional: promo };
}
/** Valida uma proposta para um conjunto de itens. Nunca aceita abaixo da soma dos mínimos nem acima do preço vigente. */
export function evaluateProposal(items: Row[], offered: number) {
  const list = items.reduce((s, i) => s + priceOf(i).current, 0);
  const floor = items.reduce((s, i) => s + priceOf(i).minimum, 0);
  if (!Number.isFinite(offered) || offered <= 0) return { valid: false as const, reason: "valor_invalido", list, floor };
  if (offered < floor) return { valid: false as const, reason: "abaixo_do_minimo", list, floor };
  return { valid: true as const, amount: Math.min(offered, list), list, floor };
}

// ============================================================ CONTENT MANAGER
export const isAvailable = (c: Row) => c.status === "ativo" && c.available;
export const availability = (c: Row) => (c.status === "arquivado" ? "archived" : c.status === "pausado" ? "paused" : !c.available ? "unavailable" : "available");
/** Visão pública (o que a IA pode ver): sem caminho de arquivo, sem mínimo. */
export function publicView(c: Row, extra: Record<string, unknown> = {}) {
  const p = priceOf(c);
  return { content_id: "c:" + c.id, content_type: c.kind, title: c.name, description: c.description || undefined,
    price_cents: p.current, original_price_cents: p.promotional ? p.original : undefined, promotional: !!p.promotional,
    duration_seconds: c.kind === "VIDEO" ? c.duration_seconds ?? undefined : undefined, availability_status: availability(c), ...extra };
}
export const stripId = (id: string) => String(id || "").replace(/^c:/, "");
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export async function getContent(ws: string, id: string): Promise<Row | null> {
  const cid = stripId(id);
  if (!isUuid(cid)) return null;
  const { data } = await sb.from("contents").select(COLS).eq("workspace_id", ws).eq("id", cid).maybeSingle();
  return (data as Row) || null;
}

type Filter = { kind?: Kind; maxPrice?: number; minPrice?: number; agentId?: string | null; includeUnavailable?: boolean };
export async function listContents(ws: string, f: Filter = {}): Promise<(Row & { files?: number })[]> {
  let q = sb.from("contents").select(COLS).eq("workspace_id", ws).eq("is_preview", false);
  if (!f.includeUnavailable) q = q.eq("status", "ativo").eq("available", true);
  if (f.kind) q = q.eq("kind", f.kind);
  const { data } = await q.order("price_cents").limit(200);
  let list = ((data || []) as Row[]).filter((c) => !c.agent_id || !f.agentId || c.agent_id === f.agentId);
  // preço filtrado pelo preço vigente (promoção conta)
  if (f.maxPrice) list = list.filter((c) => priceOf(c).current <= f.maxPrice!);
  if (f.minPrice) list = list.filter((c) => priceOf(c).current >= f.minPrice!);
  const packs = list.filter((c) => c.kind === "PACK");
  if (packs.length) {
    const items = await packFiles(ws, packs.map((p) => p.id));
    for (const p of packs) (p as any).files = (items.get(p.id) || []).length;
    list = list.filter((c) => c.kind !== "PACK" || ((c as any).files || 0) > 0); // pack vazio não é oferecido
  }
  return list;
}

// ============================================================ PACK ENGINE
/** Arquivos (fotos/vídeos) de cada pack, na ordem cadastrada. */
export async function packFiles(ws: string, packIds: string[]) {
  const out = new Map<string, Row[]>();
  if (!packIds.length) return out;
  const { data: rel } = await sb.from("content_pack_items").select("pack_id,item_id,position").eq("workspace_id", ws).in("pack_id", packIds).order("position");
  const ids = [...new Set((rel || []).map((r) => r.item_id))];
  const { data: rows } = ids.length ? await sb.from("contents").select(COLS).eq("workspace_id", ws).in("id", ids) : { data: [] };
  const byId = new Map(((rows || []) as Row[]).map((r) => [r.id, r]));
  for (const r of rel || []) {
    const it = byId.get(r.item_id);
    if (!it?.storage_path) continue;
    out.set(r.pack_id, [...(out.get(r.pack_id) || []), it]);
  }
  return out;
}
export const searchPacks = (ws: string, f: Omit<Filter, "kind"> = {}) => listContents(ws, { ...f, kind: "PACK" });
export async function getPackItems(ws: string, packId: string) {
  const p = await getContent(ws, packId);
  if (!p || p.kind !== "PACK") return null;
  return (await packFiles(ws, [p.id])).get(p.id) || [];
}
/** Valor do pack x soma dos itens avulsos (mostra a economia; não altera preço nenhum). */
export async function calculatePackValue(ws: string, packId: string) {
  const p = await getContent(ws, packId);
  if (!p || p.kind !== "PACK") return null;
  const items = (await packFiles(ws, [p.id])).get(p.id) || [];
  const separate = items.reduce((s, i) => s + priceOf(i).current, 0);
  const price = priceOf(p).current;
  return { pack: p, items, files: items.length, photos: items.filter((i) => i.kind === "PHOTO").length, videos: items.filter((i) => i.kind === "VIDEO").length,
    price_cents: price, separate_cents: separate, savings_cents: Math.max(0, separate - price) };
}
export async function getPackDetails(ws: string, packId: string) {
  const v = await calculatePackValue(ws, packId);
  if (!v) return null;
  return { ...publicView(v.pack), files: v.files, photos: v.photos, videos: v.videos,
    items: v.items.map((i) => ({ content_id: "c:" + i.id, content_type: i.kind, title: i.name, duration_seconds: i.duration_seconds ?? undefined })),
    separate_price_cents: v.separate_cents, savings_cents: v.savings_cents };
}

// ============================================================ PHOTO / VIDEO ENGINES
export const searchPhotos = (ws: string, f: Omit<Filter, "kind"> = {}) => listContents(ws, { ...f, kind: "PHOTO" });
export const searchVideos = (ws: string, f: Omit<Filter, "kind"> = {}) => listContents(ws, { ...f, kind: "VIDEO" });
async function detailsOfKind(ws: string, id: string, kind: Kind) {
  const c = await getContent(ws, id);
  return c && c.kind === kind && !c.is_preview ? publicView(c, { has_preview: !!(await previewFor(ws, c.id)) }) : null;
}
export const getPhotoDetails = (ws: string, id: string) => detailsOfKind(ws, id, "PHOTO");
export const getVideoDetails = (ws: string, id: string) => detailsOfKind(ws, id, "VIDEO");
export const getPhotoPreview = (ws: string, id: string, lead?: string) => getContentPreview(ws, id, lead, "PHOTO");
export const getVideoPreview = (ws: string, id: string, lead?: string) => getContentPreview(ws, id, lead, "VIDEO");
export const getPhotoFile = (ws: string, id: string, lead: string) => getContentFile(ws, id, lead, "PHOTO");
export const getVideoFile = (ws: string, id: string, lead: string) => getContentFile(ws, id, lead, "VIDEO");

// ============================================================ CONTROLE DE AQUISIÇÕES
/** Arquivos que o cliente já tem direito (pedidos pagos; pack expandido). */
export async function ownedContent(ws: string, leadId: string) {
  const { data } = await sb.from("content_acquisitions").select("purchased_content_id,file_content_id,order_id").eq("workspace_id", ws).eq("customer_id", leadId);
  const purchased = new Set<string>(), files = new Map<string, string>();
  for (const r of data || []) { purchased.add(r.purchased_content_id); files.set(r.file_content_id, r.order_id); }
  return { purchased, files };
}
/** Pode receber este arquivo? Só com pedido PAGO que contenha o arquivo (direto ou dentro de um pack). */
export async function canAccess(ws: string, leadId: string, contentId: string) {
  const own = await ownedContent(ws, leadId);
  const order = own.files.get(stripId(contentId));
  return order ? { ok: true as const, order_id: order } : { ok: false as const, reason: "nao_adquirido" };
}

// ============================================================ STORAGE MANAGER
export async function fileExists(path: string | null | undefined) {
  if (!path) return false;
  const { data, error } = await sb.rpc("content_file_exists", { p_path: path });
  return !error && data === true;
}
async function logAccess(ws: string, row: { content_id?: string | null; preview_id?: string | null; lead_id?: string | null; order_id?: string | null; purpose: string; ok: boolean; reason?: string }) {
  await sb.from("content_access_log").insert({ workspace_id: ws, ...row });
}
/** Gera link assinado temporário somente depois de conferir que o arquivo existe. Registra o acesso. */
export async function signFile(ws: string, path: string, log: { content_id?: string | null; preview_id?: string | null; lead_id?: string | null; order_id?: string | null; purpose: "preview" | "delivery" | "admin" }) {
  if (!path.startsWith(ws + "/")) { await logAccess(ws, { ...log, ok: false, reason: "caminho_fora_da_conta" }); return { ok: false as const, error: "acesso_negado" }; }
  if (!(await fileExists(path))) { await logAccess(ws, { ...log, ok: false, reason: "arquivo_ausente_no_storage" }); return { ok: false as const, error: "arquivo_ausente" }; }
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
  if (error || !data?.signedUrl) { await logAccess(ws, { ...log, ok: false, reason: "falha_link: " + (error?.message || "") }); return { ok: false as const, error: "falha_ao_gerar_link" }; }
  await logAccess(ws, { ...log, ok: true });
  return { ok: true as const, url: data.signedUrl, expires_in: LINK_SECONDS };
}

/** Arquivo completo: valida conteúdo, tipo, aquisição (pedido pago) e existência. Nunca entrega arquivo de pedido pendente. */
export async function getContentFile(ws: string, id: string, leadId: string, kind?: Kind) {
  const c = await getContent(ws, id);
  if (!c) { await logAccess(ws, { content_id: isUuid(stripId(id)) ? stripId(id) : null, lead_id: leadId, purpose: "delivery", ok: false, reason: "conteudo_inexistente" }); return { ok: false as const, error: "conteudo_inexistente" }; }
  if (kind && c.kind !== kind) return { ok: false as const, error: "tipo_incorreto" };
  if (c.kind === "PACK") return { ok: false as const, error: "pack_use_os_itens" };
  const acc = await canAccess(ws, leadId, c.id);
  if (!acc.ok) { await logAccess(ws, { content_id: c.id, lead_id: leadId, purpose: "delivery", ok: false, reason: acc.reason }); return { ok: false as const, error: "nao_autorizado" }; }
  const s = await signFile(ws, c.storage_path!, { content_id: c.id, lead_id: leadId, order_id: acc.order_id, purpose: "delivery" });
  return s.ok ? { ok: true as const, url: s.url, type: c.kind, title: c.name, order_id: acc.order_id } : s;
}

// ============================================================ PREVIEW ENGINE
type Preview = { id: string; content_id: string; storage_path: string; preview_type: "PHOTO" | "VIDEO"; status: string };
export async function previewFor(ws: string, contentId: string): Promise<Preview | null> {
  const { data } = await sb.from("content_previews").select("id,content_id,storage_path,preview_type,status").eq("workspace_id", ws).eq("content_id", stripId(contentId)).eq("status", "ativo").order("created_at").limit(1);
  return (data?.[0] as Preview) || null;
}
/**
 * Prévia autorizada: a vinculada ao conteúdo pedido; sem conteúdo informado, a próxima prévia ainda não enviada
 * (vinculadas primeiro, depois as prévias soltas cadastradas como "prévia grátis"). Nunca o arquivo completo.
 */
export async function getContentPreview(ws: string, id: string | undefined, leadId?: string, kind?: Kind, opts: { sent?: string[]; agentId?: string | null } = {}) {
  const sent = opts.sent || [];
  let pv: { key: string; preview_id: string | null; content_id: string | null; path: string; type: "PHOTO" | "VIDEO"; title: string } | null = null;
  if (id) {
    const c = await getContent(ws, id);
    if (!c || c.is_preview) return { ok: false as const, error: "conteudo_inexistente" };
    if (kind && c.kind !== kind) return { ok: false as const, error: "tipo_incorreto" };
    if (!isAvailable(c)) return { ok: false as const, error: "conteudo_indisponivel" };
    const p = await previewFor(ws, c.id);
    if (!p) return { ok: false as const, error: "sem_previa_para_este_conteudo" };
    pv = { key: "p:" + p.id, preview_id: p.id, content_id: c.id, path: p.storage_path, type: p.preview_type, title: c.name };
    if (sent.includes(pv.key)) return { ok: false as const, error: "previa_ja_enviada" };
  } else {
    const { data: linked } = await sb.from("content_previews").select("id,content_id,storage_path,preview_type,contents!inner(name,status,available,agent_id)")
      .eq("workspace_id", ws).eq("status", "ativo").order("created_at").limit(50);
    const l = (linked || []).find((p: any) => p.contents.status === "ativo" && p.contents.available && (!p.contents.agent_id || !opts.agentId || p.contents.agent_id === opts.agentId)
      && (!kind || p.preview_type === kind) && !sent.includes("p:" + p.id)) as any;
    if (l) pv = { key: "p:" + l.id, preview_id: l.id, content_id: l.content_id, path: l.storage_path, type: l.preview_type, title: l.contents.name };
    else {
      const { data: loose } = await sb.from("contents").select(COLS).eq("workspace_id", ws).eq("is_preview", true).eq("status", "ativo").eq("available", true).order("created_at").limit(50);
      const c = ((loose || []) as Row[]).find((x) => x.storage_path && (!x.agent_id || !opts.agentId || x.agent_id === opts.agentId) && (!kind || x.kind === kind) && !sent.includes("c:" + x.id));
      if (c) pv = { key: "c:" + c.id, preview_id: null, content_id: c.id, path: c.storage_path!, type: c.kind === "VIDEO" || c.mime?.startsWith("video") ? "VIDEO" : "PHOTO", title: c.name };
    }
    if (!pv) return { ok: false as const, error: "sem_previas_disponiveis" };
  }
  const s = await signFile(ws, pv.path, { content_id: pv.content_id, preview_id: pv.preview_id, lead_id: leadId || null, purpose: "preview" });
  if (!s.ok) return s;
  return { ok: true as const, key: pv.key, url: s.url, type: pv.type, title: pv.title, content_id: pv.content_id ? "c:" + pv.content_id : null };
}

// ============================================================ CONTENT SELECTOR
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const STOP = new Set(["de", "da", "do", "das", "dos", "e", "a", "o", "as", "os", "um", "uma", "com", "pra", "para", "por", "que", "tem", "quero", "voce", "vc", "me", "mais", "algo", "alguma", "algum"]);
const words = (s: string) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));

export type SelectInput = { query?: string; kind?: Kind | "ANY"; budgetCents?: number; preferences?: string; presented?: string[]; leadId?: string; agentId?: string | null; limit?: number };
/**
 * Seleciona opções reais do inventário. Considera pedido, tipo, preferências, preço, disponibilidade,
 * histórico de compras (não reoferece o que já foi comprado) e o que já foi apresentado (vai para o fim).
 * Se nada cabe no orçamento, devolve as alternativas mais baratas.
 */
export async function selectContent(ws: string, input: SelectInput) {
  const kind = input.kind && input.kind !== "ANY" ? input.kind : undefined;
  const all = await listContents(ws, { kind, agentId: input.agentId });
  const owned = input.leadId ? await ownedContent(ws, input.leadId) : { purchased: new Set<string>(), files: new Map<string, string>() };
  const presented = new Set((input.presented || []).map(stripId));
  const q = words(input.query || ""), pref = words(input.preferences || "");
  const pfiles = await packFiles(ws, all.filter((c) => c.kind === "PACK").map((c) => c.id));

  const scored = all.filter((c) => !owned.purchased.has(c.id)).map((c) => {
    const text = norm(`${c.name} ${c.description || ""}`);
    const qHits = q.filter((w) => text.includes(w)).length, pHits = pref.filter((w) => text.includes(w)).length;
    const files = c.kind === "PACK" ? pfiles.get(c.id) || [] : [];
    const ownedInside = files.filter((f) => owned.files.has(f.id)).length;
    const price = priceOf(c).current;
    const fits = !input.budgetCents || price <= input.budgetCents;
    const reasons: string[] = [];
    if (qHits) reasons.push("combina com o pedido");
    if (pHits) reasons.push("combina com as preferências");
    if (priceOf(c).promotional) reasons.push("em promoção");
    if (input.budgetCents && fits) reasons.push("cabe no orçamento");
    if (ownedInside) reasons.push(`${ownedInside} arquivo(s) do pack já comprado(s)`);
    const score = qHits * 10 + pHits * 4 + (fits ? 5 : 0) - (presented.has(c.id) ? 6 : 0) - ownedInside * 3 + (priceOf(c).promotional ? 1 : 0);
    return { c, score, fits, reasons, files: files.length, presented: presented.has(c.id) };
  });
  // com termos de busca, só ficam os que batem (se algum bater); sem termos, tudo
  const matching = q.length ? scored.filter((s) => s.reasons.includes("combina com o pedido")) : scored;
  const pool = matching.length ? matching : scored;
  pool.sort((a, b) => b.score - a.score || priceOf(a.c).current - priceOf(b.c).current);
  const limit = input.limit || 5;
  const options = pool.filter((s) => s.fits).slice(0, limit);
  const alternatives = options.length ? [] : [...scored].sort((a, b) => priceOf(a.c).current - priceOf(b.c).current).slice(0, 3);
  const view = (s: typeof scored[number]) => publicView(s.c, { files: s.c.kind === "PACK" ? s.files : undefined, already_presented: s.presented || undefined, why: s.reasons.length ? s.reasons : undefined });
  return {
    matched_query: q.length ? matching.length > 0 : undefined,
    options: options.map(view),
    alternatives: alternatives.map(view),
    budget_insufficient: !!input.budgetCents && !options.length,
    already_purchased: [...owned.purchased].map((id) => "c:" + id),
    total_available: all.length,
  };
}

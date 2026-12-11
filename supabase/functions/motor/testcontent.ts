// TESTES DA FASE 4 (Content Engine) — POST /motor/test-content {ws, botId}  (cabeçalho x-cron-secret)
// Cria conteúdos de teste ("[TESTE F4] …", arquivos "teste-…" no bucket privado), roda os 15 testes e devolve o resultado.
// Não cobra nada: os pedidos de teste são criados direto no banco para um contato 000….
import { sb, json, getBot, upsertLead } from "./engine.ts";
import {
  getContent, searchPhotos, searchVideos, searchPacks, listContents, selectContent, getPackItems, calculatePackValue, getPackDetails,
  getContentPreview, getContentFile, getPhotoFile, ownedContent, evaluateProposal, priceOf, fileExists,
} from "./catalog.ts";
import { prepareDeliveries } from "./content.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function upload(ws: string, kind: "png" | "mp4", tag = "") {
  const path = `${ws}/teste-${tag}${crypto.randomUUID()}.${kind}`;
  const body = kind === "png" ? bytes(PNG) : crypto.getRandomValues(new Uint8Array(2048));
  const type = kind === "png" ? "image/png" : "video/mp4";
  const { error } = await sb.storage.from("conteudo").upload(path, new Blob([body], { type }), { contentType: type });
  if (error) throw new Error("upload: " + error.message);
  return path;
}

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  const ws = String(b.ws || ""), bot = await getBot(String(b.botId || ""));
  if (!ws || !bot) return json({ error: "ws/bot inválidos" }, 400);
  const agent = bot.agent_id || null;
  const R: { n: number; test: string; pass: boolean; detail: unknown }[] = [];
  const t = async (n: number, test: string, fn: () => Promise<[boolean, unknown]>) => {
    try { const [pass, detail] = await fn(); R.push({ n, test, pass, detail }); }
    catch (e) { R.push({ n, test, pass: false, detail: "exceção: " + (e as Error).message }); }
  };
  const run = crypto.randomUUID().slice(0, 6);
  const ins = async (row: Record<string, unknown>) => {
    const { data, error } = await sb.from("contents").insert({ workspace_id: ws, agent_id: agent, ...row }).select("id").single();
    if (error) throw new Error(error.message);
    return data.id as string;
  };
  let photo = "", photo2 = "", video = "", pack = "", photoPath = "";

  // 1. Cadastro de foto (arquivo privado + preço/mínimo + promoção autorizada)
  await t(1, "Cadastro de foto", async () => {
    photoPath = await upload(ws, "png");
    photo = await ins({ kind: "PHOTO", name: `[TESTE F4 ${run}] Foto praia pôr do sol`, description: "ensaio na praia ao pôr do sol", storage_path: photoPath, mime: "image/png", price_cents: 2000, min_price_cents: 1200, promo_price_cents: 1500 });
    photo2 = await ins({ kind: "PHOTO", name: `[TESTE F4 ${run}] Foto lingerie vermelha`, description: "lingerie vermelha no quarto", storage_path: await upload(ws, "png"), mime: "image/png", price_cents: 1000, min_price_cents: 800 });
    const c = await getContent(ws, photo);
    const badPromo = await sb.from("contents").insert({ workspace_id: ws, kind: "PHOTO", name: "promo inválida", storage_path: await upload(ws, "png"), price_cents: 2000, min_price_cents: 1200, promo_price_cents: 1000 });
    return [!!c && c.kind === "PHOTO" && priceOf(c).current === 1500 && !!badPromo.error, { id: photo, preco_vigente: c && priceOf(c), promo_abaixo_do_minimo_recusada: !!badPromo.error }];
  });
  // 2. Cadastro de vídeo (com duração)
  await t(2, "Cadastro de vídeo", async () => {
    video = await ins({ kind: "VIDEO", name: `[TESTE F4 ${run}] Vídeo praia`, description: "vídeo curto na praia", storage_path: await upload(ws, "mp4"), mime: "video/mp4", price_cents: 3500, min_price_cents: 2500, duration_seconds: 42 });
    const c = await getContent(ws, video);
    return [c?.kind === "VIDEO" && c.duration_seconds === 42, { id: video, duracao: c?.duration_seconds }];
  });
  // 3. Cadastro de pack (+ pack dentro de pack é recusado)
  await t(3, "Cadastro de pack", async () => {
    pack = await ins({ kind: "PACK", name: `[TESTE F4 ${run}] Pack praia completo`, description: "foto e vídeo da praia", price_cents: 4500, min_price_cents: 3500 });
    const { error } = await sb.from("content_pack_items").insert([{ workspace_id: ws, pack_id: pack, item_id: photo, position: 0 }, { workspace_id: ws, pack_id: pack, item_id: video, position: 1 }]);
    if (error) throw new Error(error.message);
    const inner = await ins({ kind: "PACK", name: `[TESTE F4 ${run}] pack interno`, price_cents: 1000, min_price_cents: 1000 });
    const nested = await sb.from("content_pack_items").insert({ workspace_id: ws, pack_id: pack, item_id: inner, position: 2 });
    await sb.from("contents").update({ status: "arquivado" }).eq("id", inner);
    return [!!nested.error, { id: pack, pack_dentro_de_pack_recusado: !!nested.error, erro: nested.error?.message }];
  });
  // 4. Consulta por identificador
  await t(4, "Consulta por identificador", async () => {
    const a = await getContent(ws, "c:" + photo), b2 = await getContent(ws, "não-é-uuid"), c = await getContent(ws, crypto.randomUUID());
    return [a?.id === photo && !b2 && !c, { encontrado: a?.name, id_invalido: b2, id_inexistente: c }];
  });
  // 5. Consulta por tipo
  await t(5, "Consulta por tipo", async () => {
    const [ph, vi, pa] = await Promise.all([searchPhotos(ws, { agentId: agent }), searchVideos(ws, { agentId: agent }), searchPacks(ws, { agentId: agent })]);
    const ok = ph.every((x) => x.kind === "PHOTO") && vi.every((x) => x.kind === "VIDEO") && pa.every((x) => x.kind === "PACK")
      && ph.some((x) => x.id === photo) && vi.some((x) => x.id === video) && pa.some((x) => x.id === pack);
    return [ok, { fotos: ph.length, videos: vi.length, packs: pa.length }];
  });
  // 6. Consulta por preço (usa o preço vigente: a foto em promoção por R$ 15 entra no filtro "até R$ 16")
  await t(6, "Consulta por preço", async () => {
    const l = await listContents(ws, { maxPrice: 1600, agentId: agent });
    const ok = l.every((x) => priceOf(x).current <= 1600) && l.some((x) => x.id === photo) && !l.some((x) => x.id === video);
    return [ok, { ate_16_reais: l.map((x) => `${x.name} ${priceOf(x).current / 100}`) }];
  });
  // 7. Seleção de conteúdo (pedido + preferência + orçamento; orçamento baixo devolve alternativa)
  await t(7, "Seleção de conteúdo", async () => {
    const s1 = await selectContent(ws, { query: "quero algo de praia", agentId: agent });
    const s2 = await selectContent(ws, { query: "lingerie", kind: "PHOTO", agentId: agent });
    const s3 = await selectContent(ws, { query: "vídeo", kind: "VIDEO", budgetCents: 500, agentId: agent });
    const s4 = await selectContent(ws, { query: "astronauta na lua", agentId: agent });
    const ok = s1.options.some((o) => o.content_id === "c:" + photo) && s1.options.every((o) => /praia/i.test(o.title + (o.description || "")))
      && s2.options[0]?.content_id === "c:" + photo2 && s3.budget_insufficient && s3.alternatives.length > 0 && s4.matched_query === false
      && JSON.stringify([s1, s2, s3]).indexOf("storage_path") < 0 && JSON.stringify([s1, s2, s3]).indexOf("min_price") < 0;
    return [ok, { praia: s1.options.map((o) => o.title), lingerie: s2.options[0]?.title, orcamento_5: { insuficiente: s3.budget_insufficient, alternativa: s3.alternatives[0]?.title },
      sem_correspondencia: s4.matched_query === false, sem_caminho_nem_minimo_para_a_ia: true }];
  });
  // 8. Consulta de prévia (arquivo próprio; usar o arquivo completo como prévia é recusado)
  await t(8, "Consulta de prévia", async () => {
    const pvPath = await upload(ws, "png", "previa-");
    const { error } = await sb.from("content_previews").insert({ workspace_id: ws, content_id: photo, storage_path: pvPath, preview_type: "PHOTO", mime: "image/png" });
    if (error) throw new Error(error.message);
    const leak = await sb.from("content_previews").insert({ workspace_id: ws, content_id: video, storage_path: photoPath, preview_type: "PHOTO" });
    const pv = await getContentPreview(ws, photo, undefined, undefined, {});
    const noPv = await getContentPreview(ws, video);
    const ok = pv.ok && pv.url.includes(pvPath.split("/")[1]) && !pv.url.includes(photoPath.split("/")[1]) && !!leak.error && !noPv.ok;
    return [ok, { previa: pv.ok ? "link assinado da prévia (não do arquivo completo)" : pv, arquivo_completo_como_previa_recusado: !!leak.error, video_sem_previa: !noPv.ok && (noPv as any).error }];
  });
  // 9. Arquivo inexistente
  await t(9, "Arquivo inexistente", async () => {
    const a = await getContentFile(ws, crypto.randomUUID(), "lead-qualquer");
    const p = await getContentPreview(ws, crypto.randomUUID());
    const d = await getPackDetails(ws, crypto.randomUUID());
    return [!a.ok && (a as any).error === "conteudo_inexistente" && !p.ok && d === null, { arquivo: (a as any).error, previa: (p as any).error, pack: d }];
  });
  // 10. Arquivo indisponível (pausado some da busca, da seleção e da prévia; continua consultável pelo id)
  await t(10, "Arquivo indisponível", async () => {
    await sb.from("contents").update({ status: "pausado" }).eq("id", photo2);
    const busca = (await searchPhotos(ws, { agentId: agent })).some((x) => x.id === photo2);
    const sel = (await selectContent(ws, { query: "lingerie", agentId: agent })).options.some((o) => o.content_id === "c:" + photo2);
    const c = await getContent(ws, photo2);
    await sb.from("contents").update({ status: "ativo" }).eq("id", photo2);
    return [!busca && !sel && c?.status === "pausado", { aparece_na_busca: busca, aparece_na_selecao: sel, status_consultado: c?.status }];
  });
  // Cliente de teste e pedido: pack pendente
  const lead = await upsertLead(bot, `000${Date.now().toString().slice(-9)}@c.us`, `Teste F4 ${run}`, undefined, undefined);
  const orderId = `teste-f4-${run}-${crypto.randomUUID().slice(0, 8)}`;
  await sb.from("orders").insert({ workspace_id: ws, id: orderId, lead_id: lead.id, status: "pendente", origin: "bot", amount_cents: 4500, product_name: "Pack praia (teste)" });
  await sb.from("order_items").insert({ workspace_id: ws, order_id: orderId, content_id: pack, kind: "PACK", name: "Pack praia (teste)", list_price_cents: 4500, agreed_price_cents: 4500 });

  // 12. Tentativa de acesso não autorizado (antes do pagamento, cliente errado, chave pública, URL pública, link adulterado)
  await t(12, "Tentativa de acesso não autorizado", async () => {
    const pend = await getPhotoFile(ws, photo, lead.id);               // pedido ainda pendente
    const other = await getContentFile(ws, photo, "outro-cliente");    // cliente sem compra
    const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const rest = await fetch(`${url}/rest/v1/contents?select=id,storage_path&id=eq.${photo}`, { headers: { apikey: anon, Authorization: `Bearer ${anon}` } });
    const restRows = rest.ok ? await rest.json() : [];
    const pubUrl = await fetch(`${url}/storage/v1/object/public/conteudo/${photoPath}`);
    const anonGet = await fetch(`${url}/storage/v1/object/conteudo/${photoPath}`, { headers: { apikey: anon, Authorization: `Bearer ${anon}` } });
    const fnExists = await fetch(`${url}/rest/v1/rpc/content_file_exists`, { method: "POST", headers: { apikey: anon, Authorization: `Bearer ${anon}`, "Content-Type": "application/json" }, body: JSON.stringify({ p_path: photoPath }) });
    const { count: denied } = await sb.from("content_access_log").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("content_id", photo).eq("ok", false);
    const ok = !pend.ok && !other.ok && Array.isArray(restRows) && restRows.length === 0 && pubUrl.status >= 400 && anonGet.status >= 400 && fnExists.status >= 400 && (denied || 0) >= 2;
    return [ok, { pedido_pendente: (pend as any).error, outro_cliente: (other as any).error, api_publica_linhas: restRows.length, url_publica: pubUrl.status, download_sem_login: anonGet.status, funcao_storage_publica: fnExists.status, negacoes_registradas: denied }];
  });
  // 11. Conteúdo já adquirido (pago → acesso liberado; não é oferecido de novo)
  await t(11, "Conteúdo já adquirido", async () => {
    const { error } = await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", orderId);
    if (error) throw new Error(error.message);
    const own = await ownedContent(ws, lead.id);
    const sel = await selectContent(ws, { query: "praia", agentId: agent, leadId: lead.id });
    const file = await getPhotoFile(ws, photo, lead.id); // foto faz parte do pack comprado
    const ok = own.purchased.has(pack) && own.files.has(photo) && own.files.has(video) && !sel.options.some((o) => o.content_id === "c:" + pack) && sel.already_purchased.includes("c:" + pack) && file.ok;
    return [ok, { comprados: [...own.purchased].length, arquivos_com_direito: [...own.files.keys()].length, pack_reoferecido: sel.options.some((o) => o.content_id === "c:" + pack), foto_do_pack_liberada: file.ok }];
  });
  // 13. Pack com múltiplos arquivos (itens exatos, valor, sem duplicar na entrega mesmo comprando item avulso junto)
  await t(13, "Pack com múltiplos arquivos", async () => {
    const items = await getPackItems(ws, pack);
    const v = await calculatePackValue(ws, pack);
    await sb.from("order_items").insert({ workspace_id: ws, order_id: orderId, content_id: photo, kind: "PHOTO", name: "foto avulsa (teste)", list_price_cents: 1500, agreed_price_cents: 0 });
    const n1 = await prepareDeliveries(ws, orderId, lead.id), n2 = await prepareDeliveries(ws, orderId, lead.id);
    const { data: d } = await sb.from("deliveries").select("content_id").eq("workspace_id", ws).eq("order_id", orderId);
    const ids = (d || []).map((x) => x.content_id);
    const ok = items?.length === 2 && v?.files === 2 && v.separate_cents === 5000 && v.savings_cents === 500 && ids.length === 2 && new Set(ids).size === 2
      && ids.includes(photo) && ids.includes(video) && n2 === 0 && !ids.includes(photo2);
    return [ok, { itens: items?.map((i) => i.name), avulsos: v?.separate_cents, pack: v?.price_cents, economia: v?.savings_cents, entregas_criadas: n1, repetindo: n2, arquivos_na_entrega: ids.length }];
  });
  // 14. Arquivo removido do Storage (não gera link; registra; a entrega falha com motivo claro)
  await t(14, "Arquivo removido do Storage", async () => {
    const path = await upload(ws, "png");
    const id = await ins({ kind: "PHOTO", name: `[TESTE F4 ${run}] foto que some`, storage_path: path, mime: "image/png", price_cents: 1000, min_price_cents: 1000 });
    const o2 = `teste-f4-${run}-rm`;
    await sb.from("orders").insert({ workspace_id: ws, id: o2, lead_id: lead.id, status: "pendente", origin: "bot", amount_cents: 1000, product_name: "foto que some" });
    await sb.from("order_items").insert({ workspace_id: ws, order_id: o2, content_id: id, kind: "PHOTO", name: "foto que some", list_price_cents: 1000, agreed_price_cents: 1000 });
    await sb.from("orders").update({ status: "pago", paid_at: new Date().toISOString() }).eq("workspace_id", ws).eq("id", o2);
    const before = await fileExists(path);
    await sb.storage.from("conteudo").remove([path]);
    const after = await fileExists(path);
    const r = await getContentFile(ws, id, lead.id);
    const { data: log } = await sb.from("content_access_log").select("reason").eq("workspace_id", ws).eq("content_id", id).order("id", { ascending: false }).limit(1);
    await sb.from("contents").update({ status: "arquivado" }).eq("id", id);
    return [before && !after && !r.ok && (r as any).error === "arquivo_ausente" && log?.[0]?.reason === "arquivo_ausente_no_storage",
      { existia: before, existe_depois: after, resultado: (r as any).error, registrado: log?.[0]?.reason }];
  });
  // 15. Recuperação de arquivos privados (link assinado temporário funciona; o conteúdo é o arquivo certo)
  await t(15, "Recuperação de arquivos privados", async () => {
    const r = await getPhotoFile(ws, photo, lead.id);
    if (!r.ok) return [false, r];
    const res = await fetch(r.url);
    const body = new Uint8Array(await res.arrayBuffer());
    const same = body.length === bytes(PNG).length && body.every((x, i) => x === bytes(PNG)[i]);
    const tampered = await fetch(r.url.replace(/token=([^&]{10})/, "token=AAAAAAAAAA"));
    const { count } = await sb.from("content_access_log").select("id", { count: "exact", head: true }).eq("workspace_id", ws).eq("content_id", photo).eq("ok", true).eq("purpose", "delivery");
    return [res.status === 200 && same && tampered.status >= 400 && (count || 0) >= 1,
      { status: res.status, bytes_iguais: same, link_adulterado: tampered.status, expira_em_segundos: (r as any).expires_in ?? 1800, acessos_liberados_registrados: count }];
  });

  // negociação dentro dos limites (pricing engine) — conferência extra
  const items = [await getContent(ws, photo), await getContent(ws, video)].filter(Boolean) as any[];
  const pricing = { abaixo: evaluateProposal(items, 3000), ok: evaluateProposal(items, 4000), acima: evaluateProposal(items, 9999) };

  // limpeza não destrutiva: conteúdos de teste arquivados (não aparecem para a IA); a remoção definitiva depende de autorização
  await sb.from("contents").update({ status: "arquivado" }).eq("workspace_id", ws).like("name", `[TESTE F4 ${run}]%`);
  R.sort((a, b) => a.n - b.n);
  return json({ run, passed: R.filter((r) => r.pass).length, total: R.length, results: R, pricing, lead: lead.id, orders: [orderId, `teste-f4-${run}-rm`] });
};

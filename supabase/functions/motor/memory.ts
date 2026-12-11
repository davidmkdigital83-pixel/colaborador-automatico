// Memory Engine (Fase 8): o que a Gabi guarda de cada cliente, com regras.
//  • Permanente: nome, estilo, preferências, interesses, observações que o próprio cliente deu.
//  • Temporária (expira sozinha): resumo da última conversa, interesse do momento, orçamento informado.
//  • Compras, último pedido, negociações e estado da jornada NÃO são copiados para cá: vêm sempre do banco (fonte única).
//  • Contradições: o valor anterior fica guardado; trocar o NOME exige que o cliente tenha dito o nome novo nesta mensagem.
//  • Privacidade: documentos, cartões, contato, endereço, saúde e senhas nunca são salvos.
import { sb } from "./engine.ts";

const DAY = 86_400_000;
export const PERMANENT = ["nome", "communication_style", "preferences", "interests", "relevant_information"] as const;
export const TEMPORARY: Record<string, number> = { last_interaction_summary: 30 * DAY, current_interest: 3 * DAY, budget_hint: 14 * DAY };
const ALIASES: Record<string, string> = { preferencias: "preferences", interesses: "interests", observacoes: "relevant_information", estilo: "communication_style",
  resumo: "last_interaction_summary", name: "nome", interesse_atual: "current_interest", orcamento: "budget_hint" };
const MERGE = new Set(["preferences", "interests"]);
export const STALE_AFTER = 90 * DAY;

const SENSITIVE: [RegExp, string][] = [
  [/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/, "documento"],
  [/\b(?:\d[ -]?){13,19}\b/, "cartao_ou_conta"],
  [/[\w.+-]+@[\w-]+\.[\w.]+/, "email"],
  [/(?:\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}-?\d{4}\b/, "telefone"],
  [/\b(rua|avenida|av\.|travessa|cep|bairro|apto|apartamento)\b/i, "endereco"],
  [/\b(senha|password|token|pin|cvv|ag[eê]ncia|conta corrente|pix (?:é|e) )\b/i, "credencial"],
  [/\b(doen[cç]a|diagn[oó]stic|rem[eé]dio|medicament|depress|ansiedade|hiv|c[aâ]ncer|gr[aá]vida|tratamento)\b/i, "saude"],
  [/\b(rg|cpf|cnh|passaporte)\b/i, "documento"],
  [/\b(1[0-7]|[1-9])\s*anos\b/i, "idade_menor"],
];
export function sensitiveReason(v: string): string | null {
  for (const [re, why] of SENSITIVE) if (re.test(v)) return why;
  return null;
}
const canon = (k: string) => ALIASES[k] || k;
const allowed = (k: string) => (PERMANENT as readonly string[]).includes(k) || k in TEMPORARY;
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
function mergeList(oldV: string, newV: string) {
  const parts = [...newV.split(/[,;]/), ...oldV.split(/[,;]/)].map((x) => x.trim()).filter(Boolean);
  const seen = new Set<string>(); const out: string[] = [];
  for (const p of parts) { const k = norm(p); if (!seen.has(k)) { seen.add(k); out.push(p); } }
  let s = out.join(", "); while (s.length > 300 && out.length > 1) { out.pop(); s = out.join(", "); }
  return s.slice(0, 300);
}

export type SaveResult = { saved: string[]; unchanged: string[]; rejected: { key: string; reason: string }[] };

/** Salva com as regras acima. source: "cliente_disse" (servidor leu na mensagem), "ia" (ferramenta), "sistema". evidence = texto do cliente neste turno. */
export async function remember(ws: string, leadId: string, data: Record<string, unknown>, opts: { source: "cliente_disse" | "ia" | "sistema"; evidence?: string }): Promise<SaveResult> {
  const r: SaveResult = { saved: [], unchanged: [], rejected: [] };
  const entries = Object.entries(data || {}).map(([k, v]) => [canon(k), String(v ?? "").trim().replace(/\s+/g, " ")] as const);
  if (!entries.length) return r;
  const { data: cur } = await sb.from("customer_memory").select("key,value,expires_at,changes").eq("workspace_id", ws).eq("lead_id", leadId);
  const now = Date.now();
  const existing = new Map((cur || []).filter((x) => !x.expires_at || Date.parse(x.expires_at) > now).map((x) => [x.key, x]));
  const rows: any[] = [];
  for (const [key, raw] of entries) {
    if (!allowed(key)) { r.rejected.push({ key, reason: "chave_nao_permitida" }); continue; }
    if (!raw) continue;
    const why = sensitiveReason(raw);
    if (why) { r.rejected.push({ key, reason: "dado_sensivel:" + why }); continue; }
    const old = existing.get(key);
    let value = raw.slice(0, 300);
    if (key === "nome") {
      value = value.split(" ").slice(0, 3).join(" ").slice(0, 60);
      if (!/^[A-Za-zÀ-ÿ' -]{2,60}$/.test(value)) { r.rejected.push({ key, reason: "nome_invalido" }); continue; }
      // contradição: só troca um nome já conhecido se o cliente disse o novo nome agora
      if (old && norm(old.value) !== norm(value) && opts.source !== "cliente_disse" && !norm(opts.evidence || "").includes(norm(value.split(" ")[0]))) {
        r.rejected.push({ key, reason: "contradiz_nome_conhecido" }); continue;
      }
    }
    if (old && MERGE.has(key)) value = mergeList(old.value, value);
    if (old && norm(old.value) === norm(value)) { r.unchanged.push(key); if (key in TEMPORARY) rows.push({ key, value: old.value, previous_value: undefined, changes: old.changes, keep: true }); continue; }
    rows.push({ key, value, previous_value: old?.value ?? null, changes: (old?.changes || 0) + (old ? 1 : 0) });
  }
  for (const row of rows) {
    const ttl = TEMPORARY[row.key];
    const rec: any = { workspace_id: ws, lead_id: leadId, key: row.key, value: row.value, updated_at: new Date().toISOString(),
      expires_at: ttl ? new Date(now + ttl).toISOString() : null, source: opts.source, changes: row.changes };
    if (!row.keep) rec.previous_value = row.previous_value;
    const { error } = await sb.from("customer_memory").upsert(rec, { onConflict: "workspace_id,lead_id,key" });
    if (error) r.rejected.push({ key: row.key, reason: "erro_banco" });
    else if (!row.keep) r.saved.push(row.key);
  }
  return r;
}

/** Memória válida + quais itens estão velhos (mais de 90 dias sem confirmação). */
export async function recall(ws: string, leadId: string) {
  const { data } = await sb.from("customer_memory").select("key,value,updated_at,expires_at,previous_value").eq("workspace_id", ws).eq("lead_id", leadId);
  const now = Date.now();
  const valid = (data || []).filter((x) => !x.expires_at || Date.parse(x.expires_at) > now);
  const values: Record<string, string> = Object.fromEntries(valid.map((x) => [x.key, x.value]));
  const stale = valid.filter((x) => !(x.key in TEMPORARY) && now - Date.parse(x.updated_at) > STALE_AFTER).map((x) => x.key);
  const changed = valid.filter((x) => x.previous_value && x.key !== "last_interaction_summary").map((x) => ({ key: x.key, before: x.previous_value }));
  return { values, stale, changed };
}

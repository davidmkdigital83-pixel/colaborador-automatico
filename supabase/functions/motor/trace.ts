// Rastreabilidade ponta a ponta (Fase 8): um trace_id por interação liga a mensagem recebida, as decisões,
// as ferramentas, a resposta enviada e o pedido/pagamento/entrega relacionados. Sem argumentos de ferramenta e sem segredos.
import { sb } from "./engine.ts";

export const newTrace = () => "tr_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);

export type TraceData = {
  trace: string; ws: string; leadId: string; botId?: string | null; channel?: string; started: number; startedIso: string;
  intents?: string[]; state?: string; action?: string; tools?: { tool: string; ok: boolean; ms?: number; error?: string }[];
  blocked?: unknown[]; replies?: number; intentScore?: number; phase?: string; model?: string; attachments?: number; results?: { tool: string; res: any }[]; outcome?: string; error?: string;
};

export async function writeTrace(d: TraceData) {
  try {
    const orderIds = [...new Set((d.results || []).map((r) => r.res?.order_id).filter((x) => typeof x === "string" && x !== "teste"))] as string[];
    const { data: conv } = await sb.from("conversations").select("id").eq("workspace_id", d.ws).eq("lead_id", d.leadId).maybeSingle();
    const paymentIds = orderIds.length ? ((await sb.from("payments").select("mp_payment_id").eq("workspace_id", d.ws).in("order_id", orderIds)).data || []).map((p) => p.mp_payment_id).filter(Boolean) : [];
    await sb.from("interaction_traces").upsert({
      trace_id: d.trace, workspace_id: d.ws, lead_id: d.leadId, bot_id: d.botId || null, conversation_id: conv?.id || null, channel: d.channel || null,
      intents: d.intents || [], journey_state: d.state || null, action: d.action || null,
      tools: (d.tools || []).map((t: any) => ({ tool: t.tool, ok: t.ok, ms: t.ms, error: t.error, ...(t.args ? { args: t.args, out: t.out } : {}) })), blocked: d.blocked || [],
      replies_sent: d.replies || 0, attachments_sent: d.attachments || 0, order_ids: orderIds, payment_ids: paymentIds,
      outcome: d.outcome || "ok", error: d.error || null, ms: Date.now() - d.started,
      intent_score: d.intentScore ?? null, phase: d.phase || null, model: d.model || null,
    });
    // liga as mensagens desta interação (entrada que disparou o turno + respostas) e os pedidos criados nela
    if (conv?.id) {
      await sb.from("messages").update({ trace_id: d.trace }).eq("conversation_id", conv.id).is("trace_id", null).eq("author", "lead")
        .gte("created_at", new Date(Date.parse(d.startedIso) - 120_000).toISOString()).lte("created_at", d.startedIso);
      await sb.from("messages").update({ trace_id: d.trace }).eq("conversation_id", conv.id).is("trace_id", null).neq("author", "lead").gte("created_at", d.startedIso);
    }
    if (orderIds.length) await sb.from("orders").update({ trace_id: d.trace }).eq("workspace_id", d.ws).in("id", orderIds).is("trace_id", null);
  } catch (e) { console.error("trace", (e as Error).message); }
}

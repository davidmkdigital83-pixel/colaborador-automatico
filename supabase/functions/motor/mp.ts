// Notificação do Mercado Pago: .../functions/v1/motor/mp-webhook?ws=<workspace>  (mesmo endpoint de antes)
// 1) valida a assinatura (x-signature) quando o segredo do webhook está configurado;
// 2) usa a notificação só como SINAL: consulta o pagamento na API oficial e aplica pelo Payment Adapter;
// 3) o mesmo aviso repetido (mesmo x-request-id) é ignorado; e o processamento em si é idempotente.
import { sb, secrets, json } from "./engine.ts";
import { applyGatewayPayment, verifyMpSignature } from "./payment_adapter.ts";

export async function handleNotification(req: Request, opts: { secretOverride?: string | null } = {}): Promise<Response> {
  const url = new URL(req.url);
  const ws = url.searchParams.get("ws") || "";
  const body = await req.json().catch(() => ({}));
  const topic = body?.type || body?.topic || url.searchParams.get("type") || url.searchParams.get("topic") || "";
  const paymentId = String(body?.data?.id || url.searchParams.get("data.id") || (url.searchParams.get("topic") === "payment" ? url.searchParams.get("id") || "" : ""));
  if (!ws || !paymentId || (topic && topic !== "payment")) return json({ ok: true, ignored: true });
  const { data: w } = await sb.from("workspaces").select("id").eq("id", ws).maybeSingle();
  if (!w) return json({ ok: true, ignored: true });

  const sec = opts.secretOverride !== undefined ? { mp_webhook_secret: opts.secretOverride } : await secrets(ws);
  const xSig = req.headers.get("x-signature"), xReq = req.headers.get("x-request-id");
  let signature: "valid" | "invalid" | "not_configured" | "absent" = "not_configured";
  if (sec.mp_webhook_secret) {
    signature = !xSig ? "absent" : (await verifyMpSignature(sec.mp_webhook_secret, xSig, xReq, paymentId)) ? "valid" : "invalid";
    if (signature !== "valid") {
      await sb.from("payment_events").insert({ workspace_id: ws, mp_payment_id: paymentId, source: "webhook", signature, ok: false, detail: { erro: "assinatura_invalida" } });
      return json({ ok: false, error: "assinatura inválida" }, 401);
    }
  }
  try {
    const r = await applyGatewayPayment(ws, paymentId, { source: "webhook", eventKey: xReq ? `mp:${paymentId}:${xReq}` : null, signature });
    // falha de comunicação com o gateway → 500 para o Mercado Pago tentar de novo
    if (!r.ok && "retry" in r && r.retry) return json({ ok: false }, 500);
    return json({ ok: true, duplicate: "duplicate" in r ? true : undefined });
  } catch (e) { console.error("mp-webhook", e); return json({ ok: false }, 500); }
}
export const handler = (req: Request) => handleNotification(req);

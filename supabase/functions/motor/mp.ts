// Notificação do Mercado Pago: .../functions/v1/mp-webhook?ws=<workspace>
// Nunca confia no corpo: consulta o pagamento na API do Mercado Pago com o token do cliente.
import { sb, secrets, fulfill, json } from "./engine.ts";

export const handler = async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const ws = url.searchParams.get("ws") || "";
  const body = await req.json().catch(() => ({}));
  const paymentId = body?.data?.id || url.searchParams.get("data.id") || (url.searchParams.get("topic") === "payment" ? url.searchParams.get("id") : null);
  if (!ws || !paymentId) return json({ ok: true });
  try {
    const sec = await secrets(ws);
    if (!sec.mp_access_token) return json({ ok: true });
    const r = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, { headers: { Authorization: `Bearer ${sec.mp_access_token}` } });
    const p = await r.json();
    const orderId = p.external_reference;
    if (!orderId) return json({ ok: true });
    if (p.status === "approved") await fulfill(ws, orderId);
    else if (["cancelled", "expired", "rejected"].includes(p.status)) await sb.from("orders").update({ status: "expirado" }).eq("workspace_id", ws).eq("id", orderId).eq("status", "pendente");
    else if (p.status === "refunded") await sb.from("orders").update({ status: "reembolsado" }).eq("workspace_id", ws).eq("id", orderId);
    else if (p.status === "charged_back") await sb.from("orders").update({ status: "estorno" }).eq("workspace_id", ws).eq("id", orderId);
  } catch (e) { console.error("mp-webhook", e); return json({ ok: false }, 500); }
  return json({ ok: true });
};

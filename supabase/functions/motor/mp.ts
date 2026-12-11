// Notificação do Mercado Pago: .../functions/v1/mp-webhook?ws=<workspace>
// Nunca confia no corpo: consulta o pagamento na API do Mercado Pago com o token do cliente.
import { sb, secrets, fulfill, json } from "./engine.ts";
import { paymentMatches } from "./pricing.ts";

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
    // registra cada aviso (um registro por pagamento do Mercado Pago, status sempre atualizado)
    const { data: o0 } = await sb.from("orders").select("id").eq("workspace_id", ws).eq("id", orderId).maybeSingle();
    if (o0) await sb.from("payments").upsert({ workspace_id: ws, order_id: orderId, provider: "mercadopago", mp_payment_id: String(p.id),
      amount_cents: Math.round(Number(p.transaction_amount || 0) * 100), status: p.status || "desconhecido", status_detail: p.status_detail || null,
      transaction_reference: orderId, confirmed_at: p.status === "approved" ? (p.date_approved || new Date().toISOString()) : null, updated_at: new Date().toISOString() }, { onConflict: "provider,mp_payment_id" });
    if (p.status === "approved") {
      // confere pedido, referência e valor antes de liberar qualquer coisa
      const { data: o } = await sb.from("orders").select("id,amount_cents,bump_cents,payment_id,status").eq("workspace_id", ws).eq("id", orderId).maybeSingle();
      if (!o) return json({ ok: true });
      if (!paymentMatches(o, p)) {
        console.error("mp-webhook divergente", orderId, p.id, p.transaction_amount);
        await sb.from("payments").update({ status: "divergente" }).eq("provider", "mercadopago").eq("mp_payment_id", String(p.id));
        await sb.from("orders").update({ status: "divergente" }).eq("workspace_id", ws).eq("id", orderId).neq("status", "pago");
        return json({ ok: true });
      }
      await fulfill(ws, orderId);
    }
    else if (["cancelled", "expired", "rejected"].includes(p.status)) await sb.from("orders").update({ status: "expirado" }).eq("workspace_id", ws).eq("id", orderId).eq("status", "pendente");
    else if (p.status === "refunded") await sb.from("orders").update({ status: "reembolsado" }).eq("workspace_id", ws).eq("id", orderId);
    else if (p.status === "charged_back") await sb.from("orders").update({ status: "estorno" }).eq("workspace_id", ws).eq("id", orderId);
  } catch (e) { console.error("mp-webhook", e); return json({ ok: false }, 500); }
  return json({ ok: true });
};

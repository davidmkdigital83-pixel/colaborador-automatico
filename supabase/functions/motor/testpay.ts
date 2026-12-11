// Rota SÓ PARA TESTES automatizados: simula "pagamento aprovado" sem cobrança real.
// Protegida pelo mesmo segredo do cron (app_config.cron_secret), que só o servidor conhece.
// Cenários: approve (pago), approve_twice (aviso duplicado), mismatch (valor divergente).
import { sb, json, fulfill } from "./engine.ts";
import { paymentMatches } from "./pricing.ts";

export const handler = async (req: Request): Promise<Response> => {
  const { data: cfg } = await sb.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  if (!cfg || req.headers.get("x-cron-secret") !== cfg.value) return json({ ok: false }, 401);
  const b = await req.json().catch(() => ({}));
  // fixture: coloca um arquivo pequeno de teste no armazenamento privado
  if (b.op === "seed_file") {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const path = `${b.ws}/teste-${crypto.randomUUID()}.png`;
    const { error } = await sb.storage.from("conteudo").upload(path, new Blob([png], { type: "image/png" }), { contentType: "image/png" });
    return json(error ? { error: error.message } : { ok: true, path });
  }
  if (b.op === "cleanup_files") {
    const { data } = await sb.storage.from("conteudo").list(String(b.ws), { search: "teste-" });
    const paths = (data || []).map((f) => `${b.ws}/${f.name}`);
    if (paths.length) await sb.storage.from("conteudo").remove(paths);
    return json({ ok: true, removed: paths.length });
  }
  const { data: o } = await sb.from("orders").select("id,amount_cents,bump_cents,payment_id,status").eq("workspace_id", b.ws).eq("id", b.orderId).maybeSingle();
  if (!o) return json({ error: "pedido não encontrado" }, 404);
  const total = (o.amount_cents + (o.bump_cents || 0)) / 100;
  const fake = { id: o.payment_id, external_reference: o.id, status: "approved", transaction_amount: b.scenario === "mismatch" ? total - 5 : total };
  if (!paymentMatches(o, fake)) {
    await sb.from("orders").update({ status: "divergente" }).eq("workspace_id", b.ws).eq("id", o.id).neq("status", "pago");
    return json({ ok: true, result: "divergente" });
  }
  await sb.from("payments").update({ status: "approved", confirmed_at: new Date().toISOString() }).eq("provider", "mercadopago").eq("mp_payment_id", String(o.payment_id));
  if (b.scenario === "approve_twice") await Promise.all([fulfill(b.ws, o.id), fulfill(b.ws, o.id)]);
  else await fulfill(b.ws, o.id);
  const { data: d } = await sb.from("deliveries").select("status").eq("workspace_id", b.ws).eq("order_id", o.id);
  return json({ ok: true, result: "pago", entregas: d });
};

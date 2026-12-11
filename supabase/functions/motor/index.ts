// Colaborador Automático — motor dos bots (uma Edge Function, várias rotas)
//   /motor/telegram?bot=<id>          webhook do Telegram
//   /motor/whatsapp?bot=<id>&s=<seg>  webhook da Evolution API
//   /motor/mp-webhook?ws=<id>         notificação do Mercado Pago
//   /motor/admin                      ações do painel (exige login)
//   /motor/waext                      extensão do Chrome (WhatsApp direto, sem API)
//   /motor/tick                       fila (pg_cron, a cada minuto)
//   /motor/test-pay                   testes automatizados (segredo do cron; sem cobrança real)
import { CORS, json } from "./engine.ts";
import { handler as telegram } from "./telegram.ts";
import { handler as whatsapp } from "./whatsapp.ts";
import { handler as mp } from "./mp.ts";
import { handler as admin } from "./admin.ts";
import { handler as tick } from "./tick.ts";
import { handler as waext } from "./waext.ts";
import { handler as testpay } from "./testpay.ts";
import { handler as testbrain } from "./testbrain.ts";
import { handler as testcontent } from "./testcontent.ts";
import { handler as testsales } from "./testsales.ts";
import { handler as testpayment } from "./testpayment.ts";
import { handler as testdelivery } from "./testdelivery.ts";
import { handler as teste2e } from "./teste2e.ts";

const routes: Record<string, (r: Request) => Promise<Response>> = { telegram, whatsapp, "mp-webhook": mp, admin, tick, waext, "test-pay": testpay, "test-brain": testbrain, "test-content": testcontent, "test-sales": testsales, "test-payment": testpayment, "test-delivery": testdelivery, "test-e2e": teste2e };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const seg = new URL(req.url).pathname.split("/").filter(Boolean).pop() || "";
  const h = routes[seg];
  if (!h) return json({ ok: true, service: "colaborador-automatico-motor" });
  return h(req);
});

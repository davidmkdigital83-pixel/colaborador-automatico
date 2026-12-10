// Colaborador Automático — motor dos bots (uma Edge Function, várias rotas)
//   /motor/telegram?bot=<id>          webhook do Telegram
//   /motor/whatsapp?bot=<id>&s=<seg>  webhook da Evolution API
//   /motor/mp-webhook?ws=<id>         notificação do Mercado Pago
//   /motor/admin                      ações do painel (exige login)
//   /motor/tick                       fila (pg_cron, a cada minuto)
import { CORS, json } from "./engine.ts";
import { handler as telegram } from "./telegram.ts";
import { handler as whatsapp } from "./whatsapp.ts";
import { handler as mp } from "./mp.ts";
import { handler as admin } from "./admin.ts";
import { handler as tick } from "./tick.ts";

const routes: Record<string, (r: Request) => Promise<Response>> = { telegram, whatsapp, "mp-webhook": mp, admin, tick };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const seg = new URL(req.url).pathname.split("/").filter(Boolean).pop() || "";
  const h = routes[seg];
  if (!h) return json({ ok: true, service: "colaborador-automatico-motor" });
  return h(req);
});

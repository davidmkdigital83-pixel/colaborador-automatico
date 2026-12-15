// Agenda de lançamentos com teaser: relacionamento com quem já comprou.
//  • o dono cadastra no painel: título, teaser (a "historinha" da próxima cena), data — a trava do banco recusa parentesco e termos de menor
//  • a Gabi conta o teaser quando a pessoa pergunta por novidades e oferece guardar (reserva)
//  • o tick avisa sozinho quem já comprou, até 3 dias antes (1 aviso por lançamento; no máximo 1 aviso de lançamento a cada 7 dias por pessoa)
//  • quando o lançamento sai, avisa quem reservou
// As mensagens automáticas são montadas pelo servidor a partir do teaser (sem IA): custo zero e nada além do que o dono escreveu.
import { sb, getBot, send, getSession, setSession, Lead } from "./engine.ts";

const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
export function whenText(iso: string, now = Date.now()) {
  const d = new Date(new Date(iso).toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const n = new Date(new Date(now).toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const days = Math.round((new Date(d.toDateString()).getTime() - new Date(n.toDateString()).getTime()) / 86_400_000);
  const dd = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
  return days <= 0 ? "hoje" : days === 1 ? "amanhã" : days < 7 ? `${DIAS[d.getDay()]} (${dd})` : `dia ${dd}`;
}

export async function upcomingLaunches(ws: string, agentId: string | null, leadId?: string) {
  let q = sb.from("content_launches").select("id,title,teaser,release_at,agent_id").eq("workspace_id", ws).eq("status", "agendado")
    .gt("release_at", new Date(Date.now() - 86_400_000).toISOString()).order("release_at").limit(3);
  if (agentId) q = q.or(`agent_id.is.null,agent_id.eq.${agentId}`);
  const { data } = await q;
  const ids = (data || []).map((l) => l.id);
  const { data: res } = leadId && ids.length ? await sb.from("launch_reservations").select("launch_id").eq("lead_id", leadId).in("launch_id", ids) : { data: [] };
  const reserved = new Set((res || []).map((r) => r.launch_id));
  return (data || []).map((l) => ({ launch_id: l.id, title: l.title, teaser: l.teaser, when: whenText(l.release_at), reserved: reserved.has(l.id) || undefined }));
}

export async function reserveLaunch(ws: string, leadId: string, launchId: string) {
  const { data: l } = await sb.from("content_launches").select("id,status,title,release_at").eq("workspace_id", ws).eq("id", launchId).maybeSingle();
  if (!l) return { ok: false, error: "lancamento_inexistente" };
  if (l.status !== "agendado") return { ok: false, error: l.status === "lancado" ? "ja_lancado" : "cancelado" };
  const { error } = await sb.from("launch_reservations").upsert({ launch_id: l.id, workspace_id: ws, lead_id: leadId }, { onConflict: "launch_id,lead_id", ignoreDuplicates: true });
  if (error) return { ok: false, error: "erro_banco" };
  return { ok: true, reserved: l.title, when: whenText(l.release_at), next: "confirme que guardou e que vai avisar quando sair" };
}

const firstName = (l: any) => { const n = String(l.name || "").trim().split(" ")[0]; return n && !/^\d/.test(n) && n.length <= 20 ? n : ""; };

/** Envia um aviso (idempotente: o registro em launch_notices é feito ANTES; se já existia, não envia de novo). */
async function notify(launch: any, lead: any, kind: "teaser" | "lancamento", text: string) {
  const { data: ins } = await sb.from("launch_notices").insert({ launch_id: launch.id, workspace_id: launch.workspace_id, lead_id: lead.id, kind }).select("lead_id");
  if (!ins?.length) return false; // já avisado
  const bot = lead.bot_id ? await getBot(lead.bot_id) : null;
  if (!bot) return false;
  // a conversa volta para a IA (se tinha sido encerrada por falta de interesse) e ela sabe do que se trata
  await sb.from("conversations").update({ handler: "ia" }).eq("workspace_id", lead.workspace_id).eq("lead_id", lead.id).eq("handler", "encerrado");
  const s = await getSession(lead as Lead);
  s.hist = [...(s.hist || []), { role: "assistant", content: text }].slice(-16);
  s.eng = { ...(s.eng || {}), idle: 0, closeOffered: false };
  s.launchNotice = { launch_id: launch.id, kind, at: Date.now() };
  await setSession(lead as Lead, s);
  await send(bot, lead as Lead, { text });
  return true;
}

/** Tick: avisos automáticos (teaser para quem já comprou; lançamento para quem reservou). */
export async function launchOutreach(count: (k: string) => void, limit = 20, only?: { launchId: string; leadIds: string[] }) {
  // lançamento de teste ("[TESTE…") nunca é processado pela rotina automática; só pelo teste, e só para os contatos do teste
  const pick = (l: any) => only ? l.id === only.launchId : !String(l.title).startsWith("[TESTE");
  const allowLead = (id: string) => !only || only.leadIds.includes(id);
  let sent = 0;
  const now = Date.now();
  // 1) saiu: avisa quem reservou (até 48 h depois de lançar)
  const { data: released } = await sb.from("content_launches").select("*").eq("status", "lancado").gt("released_at", new Date(now - 48 * 3_600_000).toISOString()).limit(10);
  for (const l of (released || []).filter(pick)) {
    const { data: rs } = await sb.from("launch_reservations").select("lead_id").eq("launch_id", l.id).limit(50);
    for (const r of (rs || []).filter((x) => allowLead(x.lead_id))) {
      if (sent >= limit) return sent;
      const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", l.workspace_id).eq("id", r.lead_id).maybeSingle();
      if (!lead || lead.blocked || lead.do_not_contact) continue;
      const nm = firstName(lead);
      if (await notify(l, lead, "lancamento", `${nm ? nm + ", s" : "S"}aiu! 😍 ${l.title} já está disponível, do jeitinho que eu te contei. Quer que eu te mande agora?`)) { sent++; count("lancamento_avisado"); }
    }
  }
  // 2) vem aí: teaser para quem já comprou (até 3 dias antes)
  const { data: soon } = await sb.from("content_launches").select("*").eq("status", "agendado")
    .gt("release_at", new Date(now).toISOString()).lt("release_at", new Date(now + 72 * 3_600_000).toISOString()).limit(10);
  for (const l of (soon || []).filter(pick)) {
    const { data: buyers } = await sb.from("orders").select("lead_id").eq("workspace_id", l.workspace_id).eq("status", "pago").limit(500);
    const ids = [...new Set((buyers || []).map((b) => b.lead_id))].filter(allowLead);
    for (const id of ids) {
      if (sent >= limit) return sent;
      const { data: lead } = await sb.from("leads").select("*").eq("workspace_id", l.workspace_id).eq("id", id).maybeSingle();
      if (!lead || lead.blocked || lead.do_not_contact) continue;
      if (l.agent_id) { const bot = lead.bot_id ? await getBot(lead.bot_id) : null; if (!bot || bot.agent_id !== l.agent_id) continue; }
      const { data: cv } = await sb.from("conversations").select("handler").eq("workspace_id", l.workspace_id).eq("lead_id", id).maybeSingle();
      if (cv?.handler === "humano") continue; // alguém da equipe está atendendo
      const { data: recent } = await sb.from("launch_notices").select("launch_id").eq("workspace_id", l.workspace_id).eq("lead_id", id).eq("kind", "teaser")
        .gt("sent_at", new Date(now - 7 * 86_400_000).toISOString()).limit(1);
      if (recent?.length) continue; // no máximo 1 teaser por semana por pessoa
      const nm = firstName(lead);
      if (await notify(l, lead, "teaser", `Oi${nm ? ", " + nm : ""}! Vim te contar uma coisa em primeira mão 🤫\n\n${l.teaser}\n\nSai ${whenText(l.release_at, now)}. Quer que eu guarde um pra você?`)) { sent++; count("teaser_enviado"); }
    }
  }
  return sent;
}

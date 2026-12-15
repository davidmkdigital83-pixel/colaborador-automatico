// Nota de interesse (Fase 8+): em vez de contar mensagens, mede intenção de compra.
//  • perguntou preço / ofereceu valor / pediu Pix / pediu conteúdo → a nota sobe e o "tempo ocioso" zera
//  • só papo → a nota cai devagar e o tempo ocioso aumenta
//  • quem já comprou tem piso alto (vale manter o relacionamento)
// Fases: VENDER (conversa à vontade) · CONDUZIR (puxa de leve pro conteúdo) · FECHAR (UMA oferta direta; sem interesse → despedida carinhosa)
// Economia: em papo solto de nota baixa, a resposta é curta e usa um modelo mais barato.
export type Eng = { score: number; idle: number; closeOffered?: boolean; paid?: number; nudgedAt?: number };
export type Phase = "VENDER" | "CONDUZIR" | "FECHAR";
export type EngOpts = { closeAfterIdle: number; buyerFloor: number };

const SIGNALS: [RegExp, number, string][] = [
  [/\bpix\b|\b(quero|vou) (comprar|pagar|levar|fechar)|\bfechad[oa]\b|\bfechou\b|\bmanda (o|a|os|as) |\bpaguei\b|\bcomo (eu )?pago\b/i, 30, "compra"],
  [/\b(pago|fa[çc]o|dou|ofere[çc]o)\s*(r\$\s*)?\d+|\d+\s*(reais|conto|pila)\b|\br\$\s*\d+/i, 20, "valor"],
  [/\bquanto\b|\bvalor\b|\bpre[çc]o\b|\bcusta\b|\bsai por\b|\bdesconto\b|\bcombo\b/i, 15, "preco"],
  [/\bfoto|\bv[ií]deo|\bpack|\bconte[uú]do|\bpr[eé]via|\bnovidade|\blan[çc]amento|\bver mais\b|\bmostra\b/i, 8, "conteudo"],
];

export function signalsOf(text: string) {
  const hit = SIGNALS.filter(([re]) => re.test(text || ""));
  return { points: hit.reduce((a, [, p]) => a + p, 0), names: hit.map(([, , n]) => n) };
}

/** Atualiza a nota a cada mensagem do cliente. paidCount = pedidos pagos até agora (compra nova também é sinal). */
export function updateEngagement(prev: Eng | undefined, text: string, paidCount: number, o: EngOpts) {
  const e: Eng = { ...(prev || {}), score: prev?.score ?? 20, idle: prev?.idle ?? 0, closeOffered: prev?.closeOffered, paid: prev?.paid ?? paidCount }; // mantém campos extras (ex.: quando foi o último convite)
  const sig = signalsOf(text);
  const bought = paidCount > (e.paid ?? 0);
  if (sig.points > 0 || bought) { e.score = Math.min(100, e.score + sig.points + (bought ? 40 : 0)); e.idle = 0; e.closeOffered = false; }
  else { e.score = Math.max(0, e.score - 6); e.idle += 1; }
  e.paid = paidCount;
  const buyer = paidCount > 0;
  if (buyer) e.score = Math.max(e.score, o.buyerFloor);
  // quem já comprou ganha o dobro de paciência antes de fechar
  const closeAt = buyer ? o.closeAfterIdle * 2 : o.closeAfterIdle;
  const phase: Phase = e.score >= 40 && e.idle < closeAt ? "VENDER" : e.idle >= closeAt ? "FECHAR" : "CONDUZIR";
  // já fez a oferta direta da fase FECHAR e a pessoa seguiu sem interesse → encerra com carinho
  const stop = phase === "FECHAR" && !!prev?.closeOffered && sig.points === 0 && !bought;
  const cheap = !buyer && sig.points === 0 && e.score < 40 && e.idle >= 3; // papo solto e já sem rumo → resposta curta, modelo mais barato
  return { eng: e, phase, stop, cheap, signals: sig.names, buyer };
}

export const PHASE_HINT: Record<Phase, string> = {
  VENDER: "a pessoa está interessada: converse à vontade e siga vendendo com naturalidade.",
  CONDUZIR: "a conversa está sem rumo de compra: responda ao que a pessoa disse e, com leveza, puxe para o conteúdo em UMA frase SUA, ligada ao assunto da conversa (nunca frase pronta de vendedor).",
  FECHAR: "a pessoa só está conversando: faça UMA oferta direta e simples (o degrau de entrada da escada) e, se ela não quiser, despeça-se com carinho dizendo que é só chamar quando quiser. Não insista.",
};

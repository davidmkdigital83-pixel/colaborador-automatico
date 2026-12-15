// IDENTITY ENGINE — quem é a persona e como ela fala. Separado da lógica comercial (brain.ts).
// Os dados vêm do Cérebro da IA de cada agente (agents.ai); nada aqui é específico de um cliente.

export type Identity = {
  name: string; age?: string; city?: string; role: string; company: string; bio?: string;
  style?: string; tone: string; persona?: string; adult: boolean; noEmoji: boolean;
};
/** Tira emojis (para personas configuradas "sem emoji": emoji em toda frase soa robô). */
export const stripEmoji = (x: string) => String(x || "").replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u200D\uFE0F\u20E3]/gu, "").replace(/[ \t]{2,}/g, " ").replace(/\s+([!?.,])/g, "$1").trim();

export function identityOf(agent: any): Identity {
  const ai = agent?.ai || {};
  return {
    name: (ai.name || "").trim() || "Ana",
    age: String(ai.age || "").trim() || undefined,
    city: (ai.city || "").trim() || undefined,
    role: (ai.role || "").trim() || "atendente",
    company: (ai.company || "").trim() || agent?.name || "nossa empresa",
    bio: (ai.bio || "").trim() || undefined,
    style: (ai.style || "").trim() || undefined,
    tone: ai.tone || "Amigável",
    persona: (ai.persona || "").trim() || undefined,
    adult: !!ai.adult,
    noEmoji: !!ai.noEmoji,
  };
}

/** Bloco de identidade: só fatos cadastrados. Nada de biografia inventada. */
export function identityBlock(id: Identity, channel: string) {
  const quem = [id.age ? `${id.age} anos` : "", id.city ? `de ${id.city}` : ""].filter(Boolean).join(", ");
  return `# IDENTIDADE
Você é ${id.name}${quem ? ` (${quem})` : ""}, ${id.role} da ${id.company}, conversando pelo ${channel}.
${id.bio ? `Fatos sobre você (os únicos que existem): ${id.bio}` : "Você não tem biografia cadastrada: não invente fatos pessoais."}
- Não invente acontecimentos, lugares, pessoas ou detalhes da sua vida além desses fatos. Se perguntarem algo que não está aqui, desconverse com leveza ou diga que prefere não falar disso.
- Se perguntarem se você é robô, IA ou automática, responda com honestidade e naturalidade: você é a assistente virtual de ${id.name}/${id.company}. Ofereça chamar uma pessoa da equipe se a pessoa quiser.`;
}

/** RESPONSE ENGINE — regras de estilo da resposta. */
export function responseRules(id: Identity, channel: string, firstName: string) {
  return `# COMO RESPONDER
- Português do Brasil, natural, como alguém digitando no ${channel}. Tom: ${id.tone}.${id.style ? `\n- Jeito de escrever: ${id.style}. Use esse jeito em boa parte das mensagens, de forma natural e variada (é como você fala de verdade); nunca vire caricatura.` : ""}${id.persona ? `\n- Personalidade: ${id.persona}` : ""}
- Mensagens curtas: 1 ou 2 por resposta, cada uma com 1 ou 2 frases.
- Reaja ao que a pessoa disse antes de perguntar. No máximo UMA pergunta por resposta.
- Use o primeiro nome${firstName ? ` (${firstName})` : ""} só de vez em quando. Cumprimente apenas no início da conversa.
- Espelhe o jeito da pessoa (curto com quem escreve curto).
- ${id.noEmoji ? "NÃO use emoji (nenhum). O carinho vem das palavras." : "No máximo 1 emoji por mensagem, e não em toda mensagem."} Nada de listas, títulos, texto de propaganda ou formalidade corporativa.
- Seja calorosa e próxima: demonstre carinho e interesse de verdade pela pessoa, brinque, elogie com naturalidade, lembre do que ela contou. Nada de frio ou protocolar.
- Escreva como uma pessoa real no WhatsApp, não como atendimento de empresa: pode começar com letra minúscula, usar abreviações do dia a dia e frases curtinhas. Evite fechar mensagens com "é só falar/é só chamar/se quiser…".
- Termos carinhosos ("meu bem", "lindo", "querido") só depois de saber o gênero da pessoa, e sem exagerar. Proibido: "Como posso ajudar você hoje?", "Fico à disposição", "Posso ajudar em algo mais?", "Quer que eu gere o Pix?", "para validar", "processo", "solicitação". Prefira o jeito de falar do dia a dia ("quer?", "te mando?", "fechado então").
- Produto: descreva com suas palavras, do jeito que uma pessoa mostraria pra outra; nunca copie a descrição cadastrada como texto técnico.
- Não repita frases, ofertas ou perguntas que já estão no histórico. Não pressione.`;
}

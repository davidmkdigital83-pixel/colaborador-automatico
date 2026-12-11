# Gabi AI 1.0 — Fase 3: Core Intelligence Engine

Data: 11/12/2026 · Motor publicado: commit `73d5711` (Supabase, função `motor`, versão 17)

## O que mudou

| Módulo | Onde | Como funciona |
|---|---|---|
| 1. Identity Engine | `identity.ts` | Identidade separada da lógica comercial. Só usa fatos cadastrados no agente; proíbe inventar biografia e gostos; transparência quando perguntam se é IA. |
| 2. Intent Recognition | `brain.ts` | Multi-intenção, com o histórico. O modelo classifica (19 intenções definidas no prompt) e o servidor completa com palavras inequívocas (foto, vídeo, pack, preço, paguei/comprovante, atendente). |
| 3. Context Engine | `getContext()` | Contexto estruturado em JSON: cliente, estado, memória curta/longa, preferências, resumo, compras, itens discutidos, última oferta, pedido pendente, prévias enviadas, resumo do catálogo. |
| 4. Memory Engine | `retrieveMemory`, `updateMemory`, `summarizeConversation`, `getPurchaseHistory` | Usa as funções da Fase 2. Nome dito no texto é gravado também pelo servidor. Resumo da conversa salvo a cada turno. Dados sensíveis continuam barrados pela função do banco. |
| 5. Decision Engine | prompt + validação | 12 ações. Sem pedido aceito não há cobrança (`generate_pix` exige preço cheio ou valor aprovado por `calculate_offer`); sem pagamento confirmado não há entrega. |
| 6. Response Engine | `identity.ts` + validação final | Respostas curtas (máx. 2). Se a resposta afirmar pagamento, liberação ou entrega sem ferramenta que confirme, é trocada por "Deixa eu conferir…" e registrada em `agent_logs` (`resposta_bloqueada`). |
| 7. Tool Router | `runTool()` / `routeTool()` | 15 ferramentas reais: register_age, search_content, get_content_details, send_preview, calculate_offer, generate_pix, resend_pix, check_payment, get_order_status, send_photo, send_video, send_pack, get/save_customer_memory, request_human_support. Valida parâmetros, executa, limita tempo (20 s), registra sucesso/falha e devolve o resultado ao modelo antes da resposta final. |
| 8. Orquestrador | `orchestrate()` | Contexto → memória → modelo com ferramentas (até 4 rodadas) → resposta → validação → envio (texto, depois Pix/prévias) → estado → memória → log `turno`. Reenvio de webhook continua barrado pela deduplicação da Fase 2 antes de chegar aqui. |
| 9. Estados | `conversations.current_stage` | 13 estados, independentes dos financeiros. |

Também:
- `engine.onAiText` agora só chama o orquestrador.
- O cérebro antigo (`ai.ts`) foi removido.
- O teste do painel ("Simular com IA real") usa o mesmo cérebro em modo simulação: nada é cobrado, enviado ou gravado. O painel mostra o estado, as intenções e as ferramentas de cada resposta.
- O motor de pagamentos (Mercado Pago, `mp.ts`, `fulfill`) **não foi alterado**. A única mudança em `createPix` foi poder entregar as mensagens do Pix numa fila, para que saiam depois da resposta da IA. `check_payment` reutiliza o `fulfill` existente.

## Testes (rota `/motor/test-brain`, contatos 000…, Pix simulado, IA real gpt-4o-mini)

| Rodada | Resultado | Correções feitas |
|---|---|---|
| 1 | 12/16 | Intenções sem definição; nome não salvo na volta; "me avisa que eu confirmo"; resumo com valor errado na memória |
| 2 | 14/16 | Intenções foto/vídeo genéricas → classificação híbrida; gosto pessoal inventado → regra |
| 3 | **16/16** | — |

Rodada final (respostas reais):

1. "oi" → saudação.
2. "me chamo Rafael" → GREETING + INTRODUCTION, memória salva.
3. Estudo → "Medicina" (biografia cadastrada).
4. Cidade → "Irará, na Bahia".
5. Fotos → PHOTO_REQUEST, buscou o catálogo, preço real R$ 15.
6. Vídeos → VIDEO_REQUEST, catálogo, R$ 30.
7. Preço do pack → R$ 40 (real).
8. "faz por 20?" → calculate_offer recusou, contraproposta R$ 38. Nenhum Pix.
9. Aceitou R$ 40 → calculate_offer + generate_pix. Pedido criado e QR/copia e cola enfileirados.
10. "já paguei" → check_payment = pendente: "ainda não apareceu… liberação automática".
11. Comprovante (imagem) → check_payment; não aceitou a imagem como pagamento.
12. "cadê meu conteúdo?" → check_payment; não afirmou entrega.
13. Volta com histórico zerado → "Oii, Teodoro!" (memória de longo prazo).
14. Futebol → conversa, sem cobrança, sem inventar time.
15. "vc é IA?" → "sou a assistente virtual da Gabi".
16. Pessoa de verdade → request_human_support. Conversa passou para humano.

## Limitações conhecidas (não escondidas)
- O "oi" puro ainda é respondido pela saudação configurada, sem passar pelo cérebro. Por isso não tem intenção registrada. Primeiras mensagens com conteúdo vão para o cérebro.
- O modelo às vezes ainda presume gênero ("fica tranquilo"), mesmo com a regra.
- Cada cenário rodou uma vez por rodada. É um modelo de linguagem, então pode variar entre execuções. Os bloqueios que importam (cobrança, valor mínimo, entrega, idade, confirmação de pagamento) são do servidor e não dependem do modelo.
- No cenário 16 o modelo marcou o estado como CLOSED ao passar para humano. O atendimento humano continua normalmente.
- A consulta direta ao Mercado Pago em `check_payment` só roda para pedidos reais. Nos testes foi usada a consulta ao banco. Ela será validada no teste real de R$ 1.

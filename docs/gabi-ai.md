# Gabi AI — documentação

Sistema de atendimento e venda de conteúdos digitais por IA, rodando **dentro** do motor do Colaborador Automático
(`supabase/functions/motor`). Reutiliza o motor de Mercado Pago existente — não há segundo motor de pagamento.
Auditoria e plano: `docs/gabi-ai-plano.md`.

## Como usar (painel)
1. **Conteúdos** → cadastrar fotos e vídeos (arquivo vai para o armazenamento **privado** `conteudo`), com preço e mínimo secreto.
   Montar packs escolhendo os arquivos. Marcar "Prévia grátis" no que pode ser enviado antes do pagamento.
2. **Fluxos → IA Agente → Cérebro da IA** → modelo **"Gabi (conteúdo +18)"**. Ajustar persona, ritmo, limites e presença.
3. Conectar o WhatsApp (extensão ou Evolution) ou o Telegram ao agente.
4. **Entregas e pagamentos** → acompanhar entregas (com reenvio), avisos do Mercado Pago e decisões da IA.

## Arquitetura
| Módulo | Arquivo | Função |
|---|---|---|
| Orquestrador / fila por contato | `engine.ts` `inbound()` | junta mensagens seguidas, trava por contato, uma resposta por vez |
| Cérebro (personalidade, intenção, estado) | `ai.ts` `buildSystemPrompt()` + `engine.ts` `onAiText()` | a IA devolve JSON: `replies`, `charge`, `send_sample`, `resend_pix`, `memory`, `age_confirmed`, `minor`, `stage`, `handoff` |
| Validação (o sistema decide) | `engine.ts` `onAiText()` + `pricing.ts` | idade, limites de preço, catálogo permitido, parada por enrolação; a IA não anuncia o que foi bloqueado |
| Memória | `content.ts` `getMemory/saveMemory` → `customer_memory` | fatos do cliente, persistentes entre dias |
| Inventário | `content.ts` `searchContent/getContentDetails` → `contents`, `content_pack_items` | FOTO, VÍDEO, PACK; preço e mínimo; prévias |
| Comercial / pedido | `engine.ts` `createPix()` + `content.ts` `saveOrderItems()` → `orders`, `order_items` | preço acordado por item |
| Pagamento | `engine.ts` `createPix()` (Mercado Pago `/v1/payments`) + `mp.ts` → `payments` | webhook reconsulta o pagamento e confere id, pedido e valor (`paymentMatches`) |
| Entrega | `content.ts` `prepareDeliveries/runDeliveries` → `deliveries` | um registro por arquivo; link assinado de 30 min; nunca duplica; reprocessa falhas (`tick.ts`, até 5 tentativas) |
| Registro | `agent_logs` | memória, prévias, cobranças validadas/bloqueadas, idade, entregas, paradas |

### Ferramentas (contratos)
`search_content` → `searchContent(ws, agente, {kind, maxPrice, preview})` · `get_content_details` → `getContentDetails` ·
`calculate_offer` → `validateCharge(itens, valor)` · `create_order` + `generate_pix` → `createPix` ·
`check_payment` → webhook `mp.ts` · `get/save_customer_memory` → `getMemory/saveMemory` ·
`send_photo/send_video/send_pack` → `runDeliveries` (o tipo define os arquivos: foto/vídeo = 1 arquivo, pack = todos os itens) ·
`get_order_status` → `orders` + `deliveries` · `request_human_support` → `handoff`.

### Banco (migrations)
- `20261211050000_gabi_inventario_pagamentos_entregas.sql`: `contents`, `content_pack_items`, `order_items`, `payments`, `deliveries`,
  `customer_memory`, `agent_logs`, bucket privado `conteudo`, RLS (dono lê; escrita financeira só pelo servidor).
- `20261211060000_conversa_encerrada.sql`: estado `encerrado` da conversa.
- Reutilizados: `leads` (clientes), `conversations`/`messages` (histórico), `orders`, `agents.ai` (configuração).

### Segurança
- Conteúdo pago em armazenamento privado; só sai por link assinado após pagamento confirmado.
- Webhook do Mercado Pago nunca confia no corpo: reconsulta e confere id, referência e valor; divergência = nada liberado.
- Idempotência: pedido marcado como pago uma única vez; entrega única por arquivo (`unique(order, content)`).
- +18: idade confirmada antes de prévia, preço ou Pix (no servidor); menor de idade bloqueado em todos os canais.
- Transparência: a IA diz que é assistente virtual quando perguntada.

## Testes (Fase 9) — resultados de 11/12/2026
**Unitários** (`tests/pricing.test.mjs`, 12/12 passando): mínimo por item, oferta abaixo do mínimo, dentro da faixa, acima do preço,
combo, sem valor, itens inválidos, divisão do valor, pagamento aprovado/valor diferente/outro pedido/pendente/expirado.

**Integração** (motor real, OpenAI real, contatos de teste `000…` com Pix simulado — sem cobrança real):

| # | Cenário | Resultado |
|---|---|---|
| 1 | Primeiro contato | ok — saudação; com conteúdo na 1ª mensagem, a IA responde ao conteúdo |
| 2 | Identificação do cliente | ok — nome salvo em `customer_memory` e no contato |
| 3/4 | Continuidade e memória | ok — cliente que voltou (histórico zerado) foi reconhecido pelo nome |
| 5–7 | Consulta de foto, vídeo, pack | ok — inventário com tipo, preço e nº de arquivos no contexto |
| 8 | Negociação | ok — contraproposta inicial perto do preço cheio (R$ 35 de R$ 40) |
| 9 | Oferta abaixo do mínimo | ok — recusada sem revelar o mínimo |
| 10/11 | Pedido e Pix | ok — pedido, item com valor acordado e pagamento "pending" registrados |
| 12 | Pagamento aprovado | ok — pedido pago, pack entregue (2 arquivos) por link privado |
| 13/14 | Pendente / expirado | ok (unitário) — não libera |
| 15 | Pagamento duplicado | ok — aviso duplo simultâneo, cada arquivo entregue 1 vez |
| — | Valor divergente | ok — pedido "divergente", nada entregue |
| 16–18 | Entrega de foto, vídeo, pack | ok via pack (foto + vídeo) |
| 19 | Falha de entrega | ok — registrada com motivo, entra no reprocessamento automático |
| 20 | Cliente que retorna | ok |
| — | Trava de idade | ok — pediu Pix sem idade → IA pergunta a idade, nada é cobrado |
| — | Menor de idade | ok — bloqueado na 1ª mensagem; mensagens seguintes ignoradas |
| — | Enrolação após Pix | ok — despedida e conversa "encerrada"; pagamento reabre |

**Falhas encontradas e corrigidas durante os testes**
1. Estado "encerrado" recusado pelo banco (parada por enrolação e bloqueio de menor não funcionavam) → migration.
2. Primeira mensagem com conteúdo era ignorada (só saudação) → IA lê a primeira mensagem.
3. IA anunciava "vou gerar o Pix" quando o sistema bloqueava → resposta substituída; regra no prompt.
4. Idade dita no texto ("tenho 28") nem sempre era reconhecida → reconhecimento também no servidor.
5. Prévia anunciada com o tipo errado → prévias nomeadas no contexto.
6. Contraproposta ia direto ao mínimo → começa perto do preço cheio.

## Rota de testes
`POST /motor/test-pay` (cabeçalho `x-cron-secret`): `seed_file`, `cleanup_files`, cenários `approve`, `approve_twice`, `mismatch`.
Contatos cujo número começa com `000` nunca chamam o Mercado Pago (Pix simulado).

## Pendências conhecidas
- Pagamento real aprovado ponta a ponta (webhook do Mercado Pago real) ainda não testado — precisa de um Pix real pago (ex.: R$ 1,00).
- Entrega via Telegram e via Evolution testadas só por código; a via extensão foi testada até a fila.
- Métricas (Parte 14): parcial no Dashboard; faltam conversão por etapa e tempo até a compra.
- Galeria antiga (`galeria`) continua pública — usar **Conteúdos** para material pago.

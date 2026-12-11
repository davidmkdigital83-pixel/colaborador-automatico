# Gabi AI 1.0 — Fase 7: Delivery Engine

Data: 11/12/2026 · Commit do motor: ver `git log` (rota `/motor/test-delivery`) · Edge Function `motor` v38+

## 1. Arquitetura implementada

```
Mercado Pago ──► mp-webhook ──► payment_adapter.applyGatewayPayment (Fase 6, inalterado)
                                   │ consulta oficial → payments.financial_status = APPROVED
                                   ▼
                         orders.status = 'pago'
                                   │  (gatilho no banco = Outbox)
                                   ▼
   deliveries (1 linha por arquivo, chave de idempotência pedido+arquivo, estado QUEUED)
                                   │
          ┌────────────────────────┴────────────────────────┐
   fulfill (na hora)                           tick a cada minuto (sweepDeliveries)
          └──────────────► Delivery Orchestrator (dispatchOrder) ◄── ferramentas da IA / painel
                                   │ authorize(): pedido, cliente, pagamento APPROVED, valor igual
                                   │ Content Resolver: arquivos que pertencem ao pedido
                                   │ reserva atômica (UPDATE condicional + prazo de 90 s)
                                   │ Storage Manager: existe? formato? tamanho? → link assinado curto
                                   ▼
                   WhatsApp Delivery Adapter (integração já existente)
                     • extensão do Chrome (wa_outbox) → ACCEPTED → confirmação da extensão → SENT
                       → confirmação do aparelho → DELIVERED / READ
                     • Evolution API (helper `evo` existente) → ACCEPTED → messages.update → SENT/DELIVERED/READ
                     • Telegram (sendPhoto/sendVideo existentes) → SENT
```

A IA não decide nada sobre pagamento nem entrega: as ferramentas só pedem ao orquestrador, que consulta o banco e devolve o resultado. A frase dita ao cliente vem do resultado (`say`).

**Estados por arquivo** (coluna `deliveries.state`): QUEUED, PROCESSING, RETRYING, ACCEPTED, UNKNOWN, SENT, DELIVERED, READ, FAILED.
**Estados do pedido** (view `gabi_orders.order_state`): PAID, DELIVERING, SENT, PARTIALLY_DELIVERED, DELIVERY_FAILED, DELIVERED.

Diferenças em relação ao documento (conflitos documentados, sem alteração destrutiva):
- O documento pede “Evolution API”. Hoje o canal ativo é a **extensão do Chrome**; a Evolution não está configurada. O adaptador usa as integrações já existentes (extensão, `evo`, Telegram) — nenhuma integração nova.
- Para “só registrar o que a integração comprova”, foram acrescentados: **ACCEPTED** (entrou na fila do WhatsApp, ainda não enviado), **UNKNOWN** (sem resposta; precisa verificar antes de reenviar) e **READ**. O pedido ganhou **SENT** (enviado sem confirmação do aparelho). PARTIAL do documento = pedido PARTIALLY_DELIVERED.
- A coluna antiga `status` (pendente/enviando/enviado/falhou) continua existindo, derivada de `state` por gatilho, para não quebrar telas e consultas antigas.

## 2. Arquivos criados
- `supabase/functions/motor/delivery.ts` — orquestrador, resolver, storage manager, adaptador, recuperação, varredura, política de reenvio.
- `supabase/functions/motor/testdelivery.ts` — 18 testes obrigatórios (rota `test-delivery`).
- `supabase/migrations/20261211120000_gabi_delivery_engine.sql`
- `supabase/migrations/20261211130000_gabi_delivery_refund_outbox.sql`
- `tests/extensao.test.mjs` — testes da extensão (confirmações e verificação).
- `docs/gabi-ai-fase7-entregas.md` (este arquivo).

## 3. Arquivos modificados
- `content.ts` — `deliverOne` antigo removido; `prepareDeliveries`/`runDeliveries` delegam ao Delivery Engine.
- `engine.ts` — `fulfill` dispara a entrega quando há conteúdos/fila.
- `tick.ts` — `retryDeliveries` antigo (que reenviava às cegas) trocado por `sweepDeliveries`.
- `waext.ts` — itens presos viram verificação; confirmações da extensão; nova operação `mack` (confirmação do aparelho).
- `whatsapp.ts` — evento `messages.update` da Evolution → `onEvolutionStatus`.
- `brain.ts` — ferramentas send_photo, send_video, send_pack, get_delivery_status, get_order_delivery, retry_delivery, request_delivery_support; regra de frases.
- `testpayment.ts` — teste 17 ajustado às novas regras (ACCEPTED em vez de “enviado” falso).
- `index.ts` — rota `test-delivery`.
- `index.html` (painel) — aba Entregas mostra o estado real em português.
- Extensão `extensao/` v1.5.0 — `page.js`, `content.js`, `bg.js`, `manifest.json`.

## 4. Tabelas e migrations utilizadas
- `deliveries` (existente) + colunas: state, provider, idempotency_key (único), next_attempt_at, lease_until, outbox_id, marker, accepted_at, delivered_at, read_at, failure_kind, resend_count. Dados antigos migrados com honestidade: “enviado” sem ID de mensagem → ACCEPTED; “enviando” → UNKNOWN.
- `delivery_attempts` (nova) — cada tentativa, com resultado e erro. RLS: dono lê.
- `wa_outbox` (existente) — fila da extensão; itens de entrega levam `deliveryId` e marca invisível.
- `orders`, `payments`, `content_pack_items`, `contents`, `content_access_log`, `agent_logs`, `conversations` (existentes, só leitura/registro).
- Gatilhos: `deliveries_sync_status`, `orders_deliveries` → `deliveries_on_order_status` (Outbox; e no reembolso cancela a fila e marca FAILED `pagamento_revertido`).
- RPC `content_file_info(path)` (só service_role) — tamanho e tipo reais do arquivo no Storage.
- View `gabi_orders` redefinida com `order_state`.
Nenhuma tabela, dado ou configuração foi apagada.

## 5. Funções e endpoints criados
Funções em `delivery.ts`: `authorize`, `resolveFiles`, `ensureQueued`, `dispatchOrder`, `summary`, `retryDelivery`, `recoverExpired`, `sweepDeliveries`, `onExtAck`, `onMessageAck`, `onEvolutionStatus`, `classifyError`, `markerFor`.
Ferramentas da IA: `send_photo`, `send_video`, `send_pack`, `get_delivery_status`, `get_order_delivery`, `retry_delivery`, `request_delivery_support`.
Endpoints: `POST /motor/waext` op `mack` (novo); `POST /motor/test-delivery` (protegido por x-cron-secret). Os endpoints existentes (mp-webhook, whatsapp, waext poll/ack, admin redeliver) foram reaproveitados.

## 6. Integração com Evolution API
- Reaproveita o helper `evo` existente (`sendMedia`). Resposta com ID → ACCEPTED com `evo:<id>`. Webhook `messages.update` (SERVER_ACK → SENT, DELIVERY_ACK → DELIVERED, READ/PLAYED → READ).
- Sem resposta (timeout) → UNKNOWN: **não reenvia sozinho**; a varredura só reenvia depois de confirmar que não há prova de envio, ou o caso vai para suporte.
- Hoje a Evolution **não está configurada** no seu projeto. O canal em uso é a extensão: fila `wa_outbox` → a extensão envia com WA-JS e espera a confirmação do servidor do WhatsApp → SENT; o evento `chat.msg_ack_change` informa DELIVERED (2) e READ (3/4).
- Cada legenda leva uma marca invisível única. Se a extensão pegou um arquivo e não respondeu em 3 min, o sistema pede para ela **procurar a marca na conversa** antes de qualquer reenvio.

## 7. Integração com Supabase Storage
- Bucket privado `conteudo`. Antes de cada envio: o arquivo existe? (RPC `content_file_info`), o formato bate com o tipo (foto: jpg/png/webp; vídeo: mp4/3gp/quicktime), o tamanho cabe no canal (WhatsApp: foto 16 MB, vídeo 64 MB; Telegram: 5/20 MB)?
- Link assinado de curta duração gerado na hora, só para o arquivo daquele pedido; cada liberação ou recusa fica em `content_access_log`.
- Arquivo ausente / formato inválido / grande demais = falha permanente (não fica tentando): vai para suporte.

## 8. Estratégia de idempotência
- Chave única por arquivo: `pedido:arquivo` (índice único) — webhook repetido ou 2 pedidos ao mesmo tempo não criam linhas novas.
- Outbox no banco: a fila nasce no mesmo gatilho que marca o pedido como pago; não depende do processo continuar vivo.
- Reserva atômica: só quem consegue mudar QUEUED/RETRYING → PROCESSING (UPDATE condicional) envia; prazo de 90 s.
- Antes de reenviar algo sem confirmação: verificar (marca na conversa / ID da mensagem).
- Reembolso/estorno: itens ainda na fila são cancelados e o envio é bloqueado.

## 9. Estratégia de retry
- Só erros temporários (canal fora, storage fora, rede) entram em nova tentativa: espera 30 s, 1 min, 2 min, 4 min… (máx. 30 min), até **5 tentativas**. Depois: FAILED, conversa marcada para atenção humana, registro `entrega_falhou`.
- Erros permanentes não são repetidos.
- Pack: cada arquivo é independente; a retomada envia **só o que faltou**.
- Pedido de reenvio pelo cliente (“não chegou”): se já foi entregue ao aparelho, não reenvia; se foi enviado sem confirmação há mais de 2 min, reenvia **uma** vez; depois disso, suporte.
- Queda no meio do processamento: a varredura encontra reservas vencidas. Se já estava na fila do WhatsApp → ACCEPTED (não reenvia). Se não chegou a sair → nova tentativa. Se estava esperando a Evolution → UNKNOWN (verifica).

## 10. Testes realizados e resultados
Todos rodando contra o banco e a função publicados, com pagamento de homologação (`teste_…`), webhook real, gatilho real e a rota real da extensão. Nenhuma cobrança real, nenhuma mensagem real.

| # | Teste | Resultado |
|---|---|---|
| 1 | Foto | ✅ ACCEPTED → SENT → DELIVERED; link assinado baixa (200); Gabi: “Prontinho!…” |
| 2 | Vídeo | ✅ enviado como vídeo → READ |
| 3 | Pack | ✅ 2 arquivos, ambos SENT; pedido SENT (sem confirmação do aparelho) |
| 4 | Pendente | ✅ recusado `pedido_nao_pago`, nada na fila |
| 5 | Reembolsado | ✅ fila cancelada, extensão não recebe, novo pedido recusado `pagamento_reembolsado` |
| 6 | Webhook duplicado (5×) | ✅ 1 item por arquivo |
| 7 | 8 pedidos simultâneos | ✅ 1 item na fila, 1 tentativa |
| 8 | Arquivo inexistente | ✅ FAILED permanente após 1 tentativa, suporte acionado; “vídeo” que é PNG → `formato_nao_suportado` |
| 9 | Storage indisponível | ✅ RETRYING com espera, nada enviado |
| 10 | Evolution indisponível | ✅ 5 tentativas com espera crescente → FAILED + suporte; sem 6ª tentativa |
| 11 | Timeout | ✅ Evolution: UNKNOWN sem reenvio; extensão: verificou, achou a mensagem → SENT, sem duplicar |
| 12 | Reenvio de já enviado | ✅ ja_enviado → aguarde → reenvia 1× → reenvio_ja_feito → entrega_confirmada |
| 13 | Pack parcial | ✅ retomou só o vídeo; foto enviada 1 vez |
| 14 | Pedido de outro cliente | ✅ recusado `pedido_de_outro_cliente` |
| 15 | Arquivo fora do pedido | ✅ linha forjada → FAILED `arquivo_fora_do_pedido`, nada enviado |
| 16 | Recuperação após falha | ✅ respeita a espera; varredura retoma; SENT |
| 17 | Reinicialização no meio | ✅ antes da fila → reenviado 1×; depois da fila → não reenvia |
| 18 | Valor divergente | ✅ não entrega; mesmo marcado “pago” à mão continua bloqueado |

Resultado: **18/18** em três execuções. Regressão na mesma versão publicada: Pagamentos 18/18, Conteúdo 15/15, Vendas 15/15 + unitários 6/6, Valor livre 8/8, Cérebro da IA 16/16. Extensão: 3/3 (teste local).

## 11. Problemas encontrados
- **Regressão pega pelos testes**: ao reescrever as ferramentas de entrega, as ferramentas de memória do cliente (`get_customer_memory`/`save_customer_memory`) foram removidas por engano; a IA parou de salvar o nome. Corrigido e confirmado (3/3).
- **Envio “falso”**: o código antigo marcava “enviado” assim que o arquivo entrava na fila da extensão. Havia 1.802 itens na fila do bot de teste que nunca saíram. Agora isso é ACCEPTED, e só vira SENT com a confirmação.
- **Reenvio às cegas**: a rotina antiga do tick marcava itens sem confirmação como falha e reenviava (risco de duplicar). Removida.
- O “Vídeo Praia” do catálogo de demonstração é um PNG — o motor recusa corretamente com `formato_nao_suportado`.
- Pedido marcado “pago” manualmente no painel, sem pagamento APPROVED, **não** libera conteúdo (por regra da fase).

## 12. Pontos ainda pendentes
- Reinstalar a extensão **v1.5.0** no Chrome (sem ela, os itens ficam em ACCEPTED e não chegam a SENT/DELIVERED).
- Teste ponta a ponta real: Pix de R$1 + entrega no seu WhatsApp.
- Cadastrar a chave secreta do webhook do Mercado Pago (Fase 6).
- Configurar a Evolution, se quiser usá-la no lugar da extensão (código pronto, não testado contra um servidor real).
- Autorizar a limpeza dos dados de teste.
- O bot real `ag_dxnbktk` aponta para um agente que não existe na tabela — salvar o agente no painel.

## 13. Riscos identificados
- **Extensão depende do Chrome aberto e do WhatsApp Web conectado.** Com o PC desligado, as entregas ficam na fila (ACCEPTED) até voltar; a Gabi diz “Estou finalizando o envio…”.
- **WhatsApp Web não oficial**: risco de bloqueio do número com volume alto. Para escala, migrar para uma API oficial.
- Confirmação “entregue/lido” depende do aparelho do cliente; quem desativa a confirmação de leitura nunca aparece como READ.
- Arquivos grandes (vídeo > 64 MB) não são enviados — precisa comprimir antes de cadastrar.
- Conteúdo adulto: as salvaguardas das fases anteriores (idade, bloqueio de menores, transparência de IA) continuam valendo; a entrega só acontece para cliente não bloqueado.

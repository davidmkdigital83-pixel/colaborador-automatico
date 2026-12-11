# Gabi AI — Fase 1 (auditoria) e Fase 2 (planejamento)

## Fase 1 — O que existe hoje

| Área | Onde | Como funciona |
|---|---|---|
| Mercado Pago | `motor/engine.ts` → `createPix()` (POST `/v1/payments`, `external_reference` = id do pedido, `X-Idempotency-Key`) | Token do Mercado Pago por conta em `workspace_secrets` (só o servidor lê) |
| Webhook MP | `motor/mp.ts` → `/motor/mp-webhook?ws=` | Reconsulta o pagamento na API, confere id, pedido e valor; chama `fulfill()` (idempotente) |
| Supabase | projeto `ovpajpdifewkyiwzdyct`; 27 tabelas no `public`, todas com RLS | Painel lê/escreve só com login; motor usa service role |
| Evolution API | `motor/whatsapp.ts` + `engine.evo()`; instalador em `evolution/` | Pronto, sem servidor ligado (etapa paga) |
| WhatsApp direto | `extensao/` + `motor/waext.ts` + fila `wa_outbox` | Extensão no WhatsApp Web busca e envia |
| Telegram | `motor/telegram.ts` | Webhook com segredo por bot |
| Mensagens | `conversations` + `messages`; fila por contato `lead_inbox` + `lead_locks` | Junta mensagens seguidas, uma resposta por vez |
| Tarefas | `pg_cron` a cada minuto → `/motor/tick` (segredo em `app_config`) | Lembretes, recuperação, vencimentos, postagens |
| Banco (clientes) | `leads` (cliente por canal), `sessions` (estado + memória) | |
| Produtos | `products` (planos e packs; `files[]` → `media`) | Sem preço mínimo próprio |
| Pedidos | `orders` (itens em `items` jsonb) | Sem tabela de itens nem de pagamentos |
| Armazenamento | bucket `galeria` **público**; pasta = id do usuário | Qualquer link abre sem login |
| Autenticação | Supabase Auth, e-mail e senha; gatilho `auto_confirm` confirma o e-mail sozinho | |

## Fase 2 — Planejamento

### Reutilizar (não duplicar)
- Mercado Pago: `createPix()` + `mp.ts` (a Gabi chama a mesma camada).
- Canais: `send()` já envia para Telegram, Evolution e extensão.
- Cérebro: `ai.ts` (persona, regras, limites) + `onAiText()` (validação no servidor).
- Fila por contato, presença "digitando", parada por enrolação, trava de idade.
- `leads` = **customers** (um cliente por número/conta) — criar outra tabela duplicaria.
- `conversations`/`messages` = histórico.
- `agents.ai` = **agent_settings** (personalidade e configuração comercial).

### Faltando / a desenvolver
1. **Armazenamento privado** `conteudo` (links assinados com validade) — hoje conteúdo pago ficaria exposto.
2. **Inventário** `contents` (FOTO / VÍDEO / PACK, preço, preço mínimo, status, disponibilidade, prévia grátis) + `content_pack_items`.
3. **Itens do pedido** `order_items` (cada conteúdo comprado, preço acordado).
4. **Pagamentos** `payments` (registro de cada cobrança e de cada aviso do Mercado Pago, único por `mp_payment_id`).
5. **Entregas** `deliveries` (um registro por arquivo entregue; falhas, tentativas, reprocessamento sem duplicar).
6. **Memória** `customer_memory` (fatos do cliente em tabela própria, visível no painel).
7. **Registro de decisões** `agent_logs` (o que a IA decidiu e o que o sistema validou ou bloqueou).
8. Painel: tela **Conteúdos** (cadastro com upload privado) e **Entregas** (com reenvio).
9. Rota de teste protegida para simular pagamento aprovado sem cobrança real.

### Arquivos
- Novos: `supabase/migrations/2026121105*_gabi_*.sql`, `motor/content.ts` (inventário, preços, entrega), `motor/pricing.ts` (regras puras de preço, testáveis), `tests/` (unitários e integração), `docs/gabi-ai.md`.
- Alterados: `motor/engine.ts` (pedido com itens, registro de pagamento, entrega), `motor/ai.ts` (inventário no contexto), `motor/mp.ts` (registro em `payments`), `motor/tick.ts` (reprocessar entregas), `motor/index.ts` (rota de teste), `motor/admin.ts` (reenvio), `index.html` (telas Conteúdos e Entregas).

### Integrações a conectar
- Storage privado ↔ entrega (link assinado por 30 min, gerado só depois do pagamento).
- Inventário ↔ cérebro da IA (o que pode oferecer, preço e mínimo secreto).
- Mercado Pago ↔ `payments` ↔ `order_items` ↔ `deliveries`.

# Gabi AI — auditoria e mapa sobre o Colaborador Automático

A Gabi não é um sistema separado: é uma **persona + configuração comercial** rodando no motor que já existe
(`supabase/functions/motor`). Nada foi duplicado — Mercado Pago, entrega e memória reaproveitam o que existe.

## Mapa: estrutura pedida → onde está

| Pedido (gabi-ai/) | Onde está hoje | Situação |
|---|---|---|
| core/orchestrator, state-manager | `engine.ts` → `inbound()` (fila por contato) → `onText()` → `onAiText()` | pronto |
| core/intent-recognition | o modelo devolve JSON estruturado (`charge`, `send_sample`, `stage`, `handoff`, `age_confirmed`, `minor`, `memory`) | pronto |
| personality/* | `agents.ai` (nome, idade, cidade, bio, estilo, missão, objetivos, etapas, regras, limites) + `ai.ts` → `buildSystemPrompt()` | pronto (modelo "Gabi") |
| conversation/* | `waext.ts` (WhatsApp extensão), `whatsapp.ts` (Evolution), `telegram.ts`; histórico em `conversations` + `messages` | pronto |
| memory/customer-memory | `sessions.data.mem` (persistente por contato) + `leadContext()` (pedidos e pagamentos) | pronto |
| sales/negotiation + pricing | `onAiText()`: `floorFor()` = mínimo por produto (`ai.minPrices`) ou desconto máximo; trava no servidor | pronto |
| content/* | Galeria (`media`) + Packs/Planos (`products`, `files[]`) | funciona; **falta armazenamento privado** |
| payments/* | `createPix()` → Mercado Pago `/v1/payments`; `mp.ts` reconsulta o pagamento, confere **id, pedido e valor** | pronto |
| payments/idempotência | `fulfill()` só marca pago uma vez (update condicional) | pronto |
| delivery/* | `fulfill()` → packs: `send(media)`; planos: convite (Telegram/WhatsApp) | funciona; falta tabela de entregas + reprocessamento |
| integrations/evolution-api | `evolution/` (instalador) + `whatsapp.ts` | aguardando servidor (pago) |
| analytics/* | painel: Dashboard e Relatórios | parcial |
| admin/dashboard | `index.html` | pronto |
| tests/* | testes manuais por SQL + Playwright | falta suíte automática |

## Fluxo de pagamento (sem duplicar o motor)
Cliente aceita → IA devolve `charge {items, amount}` → servidor valida (mínimo, preço cheio, idade) →
`createPix()` cria pedido + cobrança no Mercado Pago → QR + copia e cola enviados →
MP chama `/motor/mp-webhook?ws=` → servidor reconsulta o pagamento → confere `payment_id`, `external_reference`,
valor → `fulfill()` (idempotente) → entrega.

## Regras de segurança da Gabi (+18)
- Idade confirmada antes de prévias, preços ou Pix (bloqueio no servidor, não só no prompt).
- Quem indicar ser menor é bloqueado e a conversa encerrada.
- Conversa sugestiva, sem descrições explícitas; sem encontros, chamadas ou promessa de relacionamento.
- Transparente sobre ser IA quando perguntada.
- Nenhum arquivo pago sai antes do pagamento confirmado.

## Próximas etapas
1. **Armazenamento privado para conteúdo pago** (hoje o bucket `galeria` é público) + links assinados com validade na entrega.
2. Tabela `deliveries` (registro, falhas, reprocessamento seguro) e tela de entregas com falha.
3. Inventário com tipo FOTO / VÍDEO / PACK, preço e mínimo no próprio item.
4. Métricas: conversão, ticket médio, tempo até a compra, mais vendidos.
5. Suíte de testes automáticos (20 cenários da Parte 15) com Mercado Pago em modo teste.

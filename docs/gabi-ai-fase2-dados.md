# Gabi AI — Fase 2: arquitetura de dados e memória (11/12/2026)

Regra seguida: nada recriado, nada apagado, motor do Mercado Pago intocado. Só adições.

## Tabelas reutilizadas (o nome da especificação → onde está)
| Especificação | Tabela existente | Observação |
|---|---|---|
| customers | `leads` + visão `customers` | visão traz `whatsapp_number`, `first_contact`, `last_contact`, `customer_status` |
| conversations | `conversations` | + `current_stage`, `last_message_at` |
| messages | `messages` | + `external_message_id` (único), `message_type`, `direction` (calculada) |
| orders | `orders` + visão `gabi_orders` | visão traz `order_state` (DRAFT…DELIVERY_FAILED), `payment_status`, `agreed_amount`, `total_amount` |
| agent_settings | `agents.ai` (por agente) | configuração de personalidade e comercial editada no painel |
| content_packs | `contents` com tipo `PACK` | um inventário só (mesmo id para foto, vídeo e pack); itens em `content_pack_items` |

## Tabelas criadas (Fase 1 da implementação) e ampliadas agora
`contents`, `content_pack_items`, `order_items`, `payments` (+ `transaction_reference`, `pix_copy_paste`, `expiration_date`, `confirmed_at`),
`deliveries` (+ `external_message_id`), `customer_memory` (só campos previstos), `agent_logs`.

## Relacionamentos
leads 1–1 conversations 1–N messages · leads 1–N orders 1–N order_items N–1 contents · orders 1–N payments · orders 1–N deliveries N–1 contents ·
contents(PACK) 1–N content_pack_items N–1 contents · leads 1–N customer_memory. Tudo amarrado por `workspace_id` (chaves compostas).

## Migrations
- `20261211050000_gabi_inventario_pagamentos_entregas.sql`
- `20261211060000_conversa_encerrada.sql`
- `20261211070000_gabi_dados_memoria.sql` (esta fase)

## Integridade
- Cliente único por canal: índice único `(workspace_id, bot_id, chat_id)`.
- Mensagem única por id externo: `(workspace_id, external_message_id)` — webhook repetido não duplica nem gera resposta dupla.
- Pagamento único por id do Mercado Pago; ligado ao pedido por chave composta (não há como ligar a outra conta).
- Entrega única por `(pedido, arquivo)`.
- Transições de pedido validadas no banco (gatilho `orders_transicao`): pendente→pago/expirado/substituído/divergente/cancelado;
  expirado/substituído→pago (Pix antigo pago depois é honrado); pago→reembolsado/estorno. Qualquer outra é recusada.

## Estados do pedido (visão `gabi_orders`)
AWAITING_PAYMENT, PAID, DELIVERING, DELIVERED, DELIVERY_FAILED (5 tentativas sem sucesso), EXPIRED, CANCELLED, REFUNDED,
e PAYMENT_MISMATCH (acréscimo: valor pago diferente do pedido — nada é liberado). DRAFT não ocorre hoje: o pedido nasce junto com o Pix.

## Funções
`get_customer_memory`, `save_customer_memory` (aceita só nome, estilo, preferências, interesses, informações relevantes e resumo; descarta o resto,
ex.: CPF), `get_customer_preferences`, `get_conversation_history` (limitado a 100), `get_customer_purchases`, `get_pending_orders`.
Todas `security invoker` (respeitam o acesso de quem chama); anônimo não executa. O motor usa as duas de memória.

## Segurança
RLS em todas as tabelas; dono só vê a própria conta; escrita financeira e de memória só pelo servidor; armazenamento `conteudo` privado
(link assinado de 30 min); nenhum token na tabela de pagamentos.

## Testes executados
| # | Teste | Resultado |
|---|---|---|
| 1 | Cadastro de cliente | ok — 1 cliente criado na 1ª mensagem |
| 2 | Identificação pelo WhatsApp | ok — mesmo número = mesmo cliente (`customers`) |
| 3 | Criação de conversa | ok — 1 conversa, `last_message_at` preenchido |
| 4 | Registro de mensagens | ok — entrada/saída registradas; **mesma mensagem enviada 2× ao mesmo tempo → registrada e respondida 1×** |
| 5 | Recuperação de memória | ok — memória, preferências e histórico (últimas 5); CPF enviado à função foi descartado |
| 6 | Cadastro de fotos | ok |
| 7 | Cadastro de vídeos | ok |
| 8 | Cadastro de packs | ok |
| 9 | Relacionamento dos arquivos | ok — pack → foto + vídeo, na ordem |
| 10 | Criação de pedidos | ok — compras e pendentes por cliente |
| 11 | Registro de pagamentos | ok — referência, copia e cola, vencimento e confirmação |
| 12 | Controle de entregas | ok — DELIVERED, DELIVERY_FAILED e PAYMENT_MISMATCH corretos; transição pago→pendente recusada |
| 13 | Isolamento entre clientes | ok — outra conta vê 0 em tudo (inclusive pela função de memória); anônimo sem acesso |
| 14 | Proteção dos arquivos | ok — link público: recusado; chave pública: recusado; link assinado: arquivo; link adulterado: recusado |

## Pendências
- Linha antiga de memória com chave `interesses` (e uma `age_confirmed`) mantida por não apagar dados; não é usada. Pode ser removida com autorização.
- Mensagens antigas (antes desta fase) não têm id externo.
- Entrega pela extensão: o id da mensagem do WhatsApp é gravado quando a extensão confirma o envio (requer extensão 1.4).
- Dados de teste ainda na conta (agente "Gabi Teste", conteúdos, contatos 000…): limpar com autorização.

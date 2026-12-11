# Gabi AI 1.0 — Fase 6: Payment Engine (adaptador sobre o Mercado Pago existente)

Data: 11/12/2026 · Motor publicado na função `motor` do Supabase · Migração `20261211110000_gabi_payment_engine.sql`

## 1. Arquitetura da integração

```
Gabi (Tool Router)
  generate_pix · check_payment · get_payment_details · get_order_status · cancel_payment · renew_pix
        │
        ▼
payment_adapter.ts  ── contrato, estados financeiros, log, validações, idempotência
  create_payment ─────────► createPix (engine.ts, EXISTENTE) ──► Mercado Pago /v1/payments (POST)
  get_payment_status ─┐
  get_payment_details │
  cancel_payment ─────┼──► gateway: Mercado Pago /v1/payments/{id} (GET / PUT cancel)
  reconcilePayments ──┘     ou gateway de homologação (cobranças "teste_…")
        │
        ▼
applyGatewayPayment  (ÚNICO caminho de processamento: webhook, reconsulta e ferramentas)
  consulta oficial → identifica transação → localiza pedido → confere id e valor
  → estado financeiro (com trava no banco) → fulfill (EXISTENTE, atômico) → entrega → log
        ▲
/motor/mp-webhook (MESMO endpoint de antes) → valida assinatura → applyGatewayPayment
tick (a cada minuto) → reconsulta PIX pendentes → applyGatewayPayment
```

O motor anterior foi reaproveitado sem ser substituído:
- `createPix` continua criando o pedido e a cobrança no Mercado Pago.
- `fulfill` continua sendo o único ponto que marca o pedido como pago e dispara a entrega (já era atômico).
- `paymentMatches` continua conferindo pedido, id e valor.
- Não foi criado nenhum endpoint novo para o Mercado Pago.

## 2. Arquivos criados
- `supabase/functions/motor/payment_adapter.ts`:
  - funções do adaptador;
  - gateway (Mercado Pago ou homologação);
  - estados;
  - validação de assinatura;
  - reconsulta e renovação.
- `supabase/functions/motor/testpayment.ts`: 18 testes obrigatórios (rota `/motor/test-payment`, protegida pelo segredo do cron).
- `supabase/migrations/20261211110000_gabi_payment_engine.sql`.
- `docs/gabi-ai-fase6-pagamentos.md` (este arquivo).

## 3. Arquivos modificados
- `mp.ts`:
  - **mesmo endpoint**;
  - agora valida a assinatura;
  - registra o aviso;
  - ignora avisos repetidos;
  - delega o processamento ao adaptador.

  O comportamento anterior foi preservado: consulta oficial, conferência de valor e pedido, divergente, fulfill, expirado, reembolsado e estorno.
- `brain.ts`:
  - `generate_pix` e o PIX surpresa usam `create_payment`.
  - `check_payment` usa `get_payment_status` (status real + reconsulta).
  - Ferramentas novas: `get_payment_details`, `cancel_payment`, `renew_pix`.
  - "Desistiu antes de pagar" agora cancela o PIX no Mercado Pago de verdade (pendência da Fase 5).
- `tick.ts`: reconsulta automática de PIX pendentes.
- `engine.ts`: bug corrigido em `upsertLead`. Duas primeiras mensagens simultâneas do mesmo contato devolviam um id de cliente inexistente.
- `index.html`:
  - campo "Assinatura secreta das notificações" em Integrações, com a URL do webhook já montada;
  - coluna de estado financeiro em Entregas → Pagamentos.

## 4. Endpoints utilizados
| Endpoint | Uso |
|---|---|
| `POST https://api.mercadopago.com/v1/payments` | criar o PIX (pelo `createPix` existente) |
| `GET https://api.mercadopago.com/v1/payments/{id}` | consulta oficial (webhook, reconsulta, check_payment) |
| `PUT https://api.mercadopago.com/v1/payments/{id}` `{status:"cancelled"}` | cancelar PIX pendente |
| `POST /functions/v1/motor/mp-webhook?ws=<workspace>` | notificação do Mercado Pago (já existia) |

## 5. Funções implementadas (contratos)
- `create_payment({lead, offerId, items, amount, …})`
  - Exige oferta **ACEITA** do mesmo cliente, dentro da validade e sem cobrança anterior.
  - Exige itens e valor **idênticos** aos da oferta.
  - Retorna `{ payment_id, order_id, transaction_reference, amount, pix_copy_paste, qr_code?, expiration_date, payment_status }`.
- `get_payment_status(ws, cliente, pedido?, refresh)`
  - Retorna o estado financeiro real.
  - Reconsulta o gateway se não estiver aprovado (no máximo a cada 20 s, salvo erro).
  - Traz a frase para o cliente, conforme o estado.
- `get_payment_details(ws, cliente, pedido?)`: contrato completo; só para o dono do pedido.
- `cancel_payment(ws, cliente, pedido?, motivo)`
  - Cancela no gateway.
  - O estado aplicado é sempre o que o gateway informa: se já estava pago, vale o pagamento.
- `applyGatewayPayment(ws, payment_id, origem)`: processamento único e idempotente.
- `reconcilePayments()`: PIX pendentes ou com erro de comunicação, criados entre 3 min e 72 h atrás, reconsultados a cada 10 min (15 por minuto). Nunca cria cobrança.
- `renewalCheck()` + `renew_pix`
  - Valida pedido expirado ou cancelado do próprio cliente, itens ainda à venda e não comprados, e ausência de outro PIX pendente.
  - Gera novo PIX com os mesmos itens e o mesmo valor.

**Estados financeiros** (`payments.financial_status`): PENDING, APPROVED, EXPIRED, CANCELLED, REFUNDED, REJECTED, ERROR.

Transições protegidas por trava no banco:
- **APPROVED nunca volta para PENDING.** Só pode ir para REFUNDED (ou ERROR, em divergência).
- REFUNDED é final.
- EXPIRED ou CANCELLED → APPROVED é permitido: a pessoa pagou depois e o dinheiro entrou, então vale o real.

**Log financeiro** (`payment_events`): cada criação, aviso, reconsulta, consulta, cancelamento e renovação, com origem, assinatura, status antes e depois, valor e resultado.

## 6. Webhooks configurados
- URL: `https://ovpajpdifewkyiwzdyct.supabase.co/functions/v1/motor/mp-webhook?ws=<seu workspace>`. Já é enviada em cada cobrança (`notification_url`). O painel mostra a URL pronta para cadastrar.
- **Validação:** o Mercado Pago assina com `x-signature` (`ts`, `v1`). O sistema recalcula o HMAC-SHA256 de `id:<data.id>;request-id:<x-request-id>;ts:<ts>;` com a assinatura secreta e compara em tempo constante. Sem assinatura ou assinatura errada → **401**, recusa registrada e nada processado.
- **Sem a assinatura secreta cadastrada:** o aviso é aceito, mas **apenas como sinal**. O sistema sempre consulta o pagamento na API oficial com o token da conta, então um aviso falso não confirma nada.
- **Repetição:**
  - o mesmo `x-request-id` é processado uma única vez;
  - o processamento em si também é idempotente.
- **Falha ao consultar o gateway:** responde **500** para o Mercado Pago tentar de novo, e a reconsulta automática também cobre.

## 7. Testes realizados e resultados — 18/18 (duas rodadas, as duas 18/18)
Ambiente de homologação: contatos 000… geram cobranças `teste_…` que **não vão ao Mercado Pago**. O gateway simulado responde aprovado, rejeitado, expirado, reembolsado ou falha. O webhook testado é o **endpoint real**.

| # | Teste | Resultado verificado |
|---|---|---|
| 1 | Geração de PIX | Contrato completo, status PENDING e evento "create" registrado. |
| 2 | PIX com valor correto | Pedido = cobrança = oferta = gateway = R$ 15. Referência = pedido. Código PIX = o do pedido. |
| 3 | Pedido válido | Recusados: oferta não aceita, valor diferente, oferta de outro cliente, itens diferentes, oferta vencida. 0 pedidos criados. |
| 4 | Pendente | PENDING, com a frase "Seu PIX ainda está aguardando confirmação…". |
| 5 | Aprovado | Webhook 200 → APPROVED e pedido pago, com a frase "Prontinho, seu pagamento foi confirmado. ❤️". |
| 6 | Expirado | EXPIRED e pedido expirado. A reconsulta **não** criou cobrança. A renovação validada criou novo PIX de R$ 15. A segunda renovação foi recusada (já havia PIX pendente). |
| 7 | Rejeitado | REJECTED, 0 entregas. |
| 8 | Cancelado | Outro cliente não consegue cancelar. Cancelado no gateway → CANCELLED e pedido cancelado. |
| 9 | Reembolsado | REFUNDED, pedido reembolsado, entrega não repetida. REFUNDED→PENDING e APPROVED→PENDING **bloqueados pelo banco**. |
| 10 | Webhook duplicado | 8 avisos (5 iguais + 3 diferentes): 4 repetidos ignorados, 2 arquivos entregues uma vez, 1 registro de pagamento, 1 pedido. |
| 11 | Webhook inválido | Assinatura errada 401, sem assinatura 401, estado continuou PENDING. Sem id, workspace inexistente e pagamento desconhecido: ignorados. Assinatura correta → APPROVED. 2 recusas registradas. |
| 12 | Valor divergente | ERROR, pedido divergente, 0 entregas. |
| 13 | Pedido inexistente | Ignorado, nada criado, registrado como "pedido_inexistente". |
| 14 | Cliente incorreto | Status e detalhes para outro cliente: "pedido_nao_encontrado". Pagamento de outra cobrança apontando para o pedido: **não liberou**. Arquivo para outro cliente: negado. |
| 15 | Falha de comunicação | Webhook 500, estado mantido, erro registrado. A ferramenta avisa "gateway indisponível". |
| 16 | Reconsulta | Sem novo aviso, a reconsulta encontrou o pagamento → APPROVED, pago, 1 entrega, nenhum pedido novo. |
| 17 | Entrega após confirmação | Foto enviada (DELIVERED). Pack: 2 arquivos enviados. |
| 18 | Entrega sem pagamento | 0 enviados, arquivo negado, registrado "pedido_nao_pago". |

Regressão na mesma versão (a geração de PIX da Gabi passou a usar o adaptador):
- Conversa da Fase 3: **16/16**. O cenário 13 falhou uma vez porque a IA não usou o nome salvo; corrigido com uma dica no contexto e aprovado 3 de 3 depois.
- Vendas da Fase 5: **15/15**.
- Valor livre: **8/8**.
- Regras: **6/6**.
- Conteúdos da Fase 4: **15/15**.

Durante a regressão também apareceram e foram corrigidos três problemas do valor livre:
- Pix de pack no lugar do item pedido.
- Pix duplicado na surpresa.
- R$ 50 pagos por uma foto só: agora o sistema completa com conteúdos à altura.

Também foi corrigida a criação de contato duplicado em mensagens simultâneas.

## 8. Pendências
- **Cadastrar a assinatura secreta no painel** (Integrações → Mercado Pago). Sem ela os avisos continuam seguros, porque o sistema sempre consulta a API oficial, mas não são autenticados pela assinatura.
- **Teste real de R$ 1** com PIX de verdade: confirma o caminho real (assinatura real, aviso real, consulta real). Não foi feito porque os testes automáticos não podem cobrar.
- A política de acesso permite que o dono da conta altere pedidos pelo painel (já era assim). Mudar o status de um pedido manualmente não dispara entrega nem altera o estado financeiro.
- O `qr_code` em imagem não é guardado no banco. Ele é enviado na hora, como antes. O contrato devolve o copia e cola.
- Dados de teste continuam no banco (contatos 000…, pedidos e pagamentos `teste_…`). Eles aparecem nos indicadores até serem apagados com autorização.

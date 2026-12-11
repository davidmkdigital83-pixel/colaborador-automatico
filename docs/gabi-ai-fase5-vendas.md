# Gabi AI 1.0 — Fase 5: Sales Engine

Data: 11/12/2026 · Motor publicado: commit `7d8e9e2` (Supabase, função `motor`, versão 25) · Migração `20261211090000_gabi_sales_engine.sql`

## Reaproveitado (não recriado)
- `calculate_offer` com contraproposta em degraus.
- Validação de cobrança.
- Seletor e preço vigente do Content Engine.
- `createPix` / `fulfill` do motor de pagamentos (sem alteração).
- Fila `jobs`.
- Recuperação de Pix por fluxo.

O Content Engine não mudou de comportamento.

## O que entrou

| Módulo | Implementação |
|---|---|
| 1. Sales Engine | `sales.ts` + ferramentas no Tool Router. A venda acontece na conversa; o servidor decide valores, a IA só fala do resultado. |
| 2. Pricing Engine | `getProductPrice`, `getMinimumPrice` (só no servidor), `validateOffer` (abaixo do mínimo recusa; acima do preço cobra só o preço), `calculateDiscount`, `calculateBundlePrice` (desconto de combo configurável, 0–30 %, nunca abaixo da soma dos mínimos). Nada altera preços cadastrados. |
| 3. Negotiation Engine | Situações registradas em `negotiation_events`: OFERTA_APRESENTADA, CONTRAPROPOSTA, ORCAMENTO_BAIXO, SOLICITACAO_DE_DESCONTO, ACEITACAO, RECUSA, CLIENTE_INDECISO, CANCELAMENTO, COMBINACAO, UPSELL, RETOMADA. "Tenho R$ 20" → consulta o mínimo → busca alternativa que caiba → apresenta UMA → espera a decisão. **Trava nova: o servidor só aceita um valor de cliente que esteja na mensagem do cliente** (a IA não pode inventar proposta), e só trata como orçamento quando o cliente disse que só tem aquele valor. |
| 4. Offer Engine | Tabela `offers` (offer_id, customer_id, content_ids, original_value, offered_value, offer_status, expiration_date, order_id…). Tipos: foto, vídeo, pack, combinação, alternativa, upsell. O Pix só sai de uma oferta válida (preço cheio ou valor aprovado), e a oferta fica vinculada ao pedido. Preço citado pela IA a partir da busca também vira oferta registrada. Validade configurável (padrão 24 h); vencida vira EXPIRED. |
| 5. Upsell | `get_upsell`: só depois de compra **paga**. No máximo uma sugestão por compra, nada após recusa, nunca item já comprado nem pack que contenha arquivo já comprado. |
| 6. Cross-sell | `build_bundle` / `calculate_offer` com 2+ itens. Preço pela regra de combo; tira itens já comprados e itens que já vêm em um pack da lista; avisa quando um pack existente sai mais barato. Itens incluídos ficam registrados na oferta. |
| 7. Recovery | Job `retomada`. **Desligada por padrão** (o dono liga no Cérebro da IA). Uma mensagem para oferta parada (após N horas) e um lembrete para Pix em aberto. No máximo 1 por pessoa a cada 7 dias. Nunca para quem pediu para não receber (`do_not_contact`, detectado no texto ou pela ferramenta), nem para quem foi bloqueado ou está em atendimento humano. O opt-out também passou a valer para os lembretes e recuperações de fluxo já existentes. |
| 8. Conversion | `conversations.sales_stage` + `sales_stage_history`. LEAD → INTERESTED → OFFER_PRESENTED → NEGOTIATING → OFFER_ACCEPTED → ORDER_CREATED → PAYMENT_PENDING → PURCHASE_COMPLETED / LOST. ORDER_CREATED, PAYMENT_PENDING e PURCHASE_COMPLETED vêm **só** do gatilho do pedido no banco, nunca da IA. Oferta aceita ≠ pagamento ≠ entrega. |
| 9. Ticket médio | `get_sales_metrics(ws, dias)`: valor médio, mais vendidos, descontos concedidos, conversão por oferta e por tipo, recorrentes, receita por cliente, funil e Pix pendentes. Página **Vendas (IA)** no painel, com dicas automáticas de melhoria. |
| 10. Memória comercial | `commercial_memory` no contexto da IA: oferta em aberto, recusadas, valores aceitos, estágio do funil, opt-out e "voltou depois de X horas". Ofertas recusadas não são repetidas sem algo novo. |
| 11. Integração | Fluxo: mensagem → intenção → contexto → Content Engine → Pricing → decisão → oferta → resposta → validação → pedido no aceite → Pix pelo motor existente. |
| Painel | No agente, a seção **Regras comerciais**: desconto de combo, validade da oferta, retomada (liga/desliga, horas, texto). Página **Vendas (IA)**: indicadores, mais vendidos, conversão por tipo, funil, ofertas e negociações. Ainda não conferido visualmente no navegador. |

## Testes — rota `/motor/test-sales` (IA real, contatos 000…, Pix simulado, nada cobrado)

### Regras sem IA (6/6)
- **Preços:** combo 0 % = R$ 45; 10 % = R$ 41; máximo limitado pelo mínimo = R$ 32. Abaixo do mínimo: recusado. Acima: cobra R$ 45. Degraus 28 → 26 → 23 → 20.
- **Funil:** antes de pagar, PAYMENT_PENDING com a oferta ACCEPTED. Depois de pago, PURCHASE_COMPLETED e CONVERTED. A entrega continua com estado próprio.
- **Retomada:** 1 agendada, 1 enviada, a repetição não envia de novo. Com opt-out, o job é cancelado e 0 mensagens saem.
- **Upsell:** antes da compra, nada. Depois, sugere a foto e não o vídeo comprado nem o pack que o contém. A segunda vez é bloqueada.
- **Oferta vencida:** fica EXPIRED e o funil vai para LOST.
- **Indicadores:** respondem.

### Conversas (rodada final: 15/15 — os 14 obrigatórios + 8b)

| # | Cenário | Resposta real / o que o banco registrou |
|---|---|---|
| 1 | Aceita preço original | Pix de R$ 30. Oferta ACCEPTED vinculada ao pedido. PAYMENT_PENDING. |
| 2 | Oferece menos (R$ 18) | "18 tá meio longe, mas posso fazer por R$ 28". NEGOTIATING, cliente 18 / sistema 28. Sem pedido. |
| 3 | Oferece mais (R$ 35) | "o preço é R$ 30,00 mesmo". Pix de R$ 30. |
| 4 | Só tem R$ 12 | Pack não; ofereceu a foto (R$ 12 ≥ mínimo) e esperou a decisão. ORCAMENTO_BAIXO. |
| 5 | Pede desconto | "consegui baixar pra R$ 28". SOLICITACAO_DE_DESCONTO. |
| 6 | Compara | Pack R$ 40 (foto + vídeo) × vídeo R$ 30. |
| 7 | Quer dois | R$ 45 os dois, "mas o pack junta os dois por R$ 40, economizando R$ 5". |
| 8 | Quer o pack | Pix de R$ 40. Em outra rodada, confirmou o preço antes, o que também é correto, por isso existe o 8b. |
| 8b | Pack e confirma | Pix de R$ 40 vinculado à oferta. |
| 9 | Desiste | "Tranquilo, sem pressão". Oferta REJECTED, funil LOST. |
| 10 | Volta dias depois | "Oii, Bruno! … o vídeo da praia ainda tá disponível". |
| 11 | Já comprou | "você já comprou o vídeo da praia". Nenhuma cobrança nova. |
| 12 | Aceita a oferta (R$ 25) | Pix de R$ 25. Oferta ACCEPTED com pedido. |
| 13 | Desiste antes de pagar | Oferta CANCELLED, LOST, lembretes cancelados. |
| 14 | Já tem pedido pendente | Reenviou o mesmo Pix. Continua 1 pedido só. |

Regressão na mesma versão:
- Conversa da Fase 3: **16/16**.
- Conteúdos da Fase 4: **15/15**.

### Histórico honesto das rodadas
- **1ª: 12/14.** Faltava apresentar uma opção concreta no orçamento, e o preço dito a partir da busca não virava oferta registrada. Corrigido.
- **2ª: 11/14.**
  - A IA tratou barganha como orçamento e, no pedido de desconto, **inventou uma proposta de R$ 20**, que o servidor aceitava. Corrigido com a trava "valor só se o cliente disse".
  - No pack, a IA confirmou o preço antes do Pix, o que é correto: a conferência do teste foi ajustada e o 8b foi criado para o caminho do Pix.
- **3ª: 13/14.** A IA mandou o valor em centavos (3000 em vez de 30). O servidor recusou corretamente, mas a resposta ficou estranha. Corrigido (o servidor reconhece) e a IA foi orientada a não explicar erro técnico ao cliente.
- **4ª:** rodada contaminada por rodar os testes da Fase 4 ao mesmo tempo, porque eles criam conteúdos de teste temporários no mesmo agente.
- **5ª (isolada): 15/15.**

## Limitações e pendências
- **Dados de teste afetam os indicadores.** A página Vendas mostra hoje pedidos e ofertas de teste: 189 contatos 000…, 74 pedidos de teste e 112 ofertas. A limpeza depende de autorização.
- A IA às vezes diz "me avisa quando pagar", embora a liberação seja automática; não causa erro.
- Cancelar antes de pagar **não apaga o Pix já gerado** (para não mexer no motor de pagamentos). Ele expira sozinho; se a pessoa pagar mesmo assim, recebe normalmente.
- A retomada nasce desligada: precisa ser ligada no agente para funcionar.
- Testes de LLM têm variação entre rodadas; as travas que importam (mínimo, valor dito pelo cliente, preço máximo, item já comprado, pedido duplicado, estágios de pagamento) são do servidor.

---

## Ajuste pedido em 11/12: modo "Valor livre" (nunca perder venda)

Opção nova no Cérebro da IA → Preço: **Valor livre — nunca perder venda**, com "mínimo por item" (padrão R$ 10). O agente "Gabi Teste" já está nesse modo. Os outros modos (preço fixo / cliente dá o preço) continuam iguais.

Regras (no servidor):
- O preço cadastrado vira **preço base** (só referência). O mínimo de qualquer item é o mínimo do agente (R$ 10); combos: mínimo × itens.
- A IA não fala preço fixo: pergunta "quanto vc pagaria por algo assim?".
- Quando o cliente diz um valor, o sistema sugere **uma** subida (+25 %, mínimo +R$ 5) ou um combo maior ("foto + vídeo por 35?"). Se o cliente não topa, **aceita o valor dele**. É uma tentativa por negociação, mesmo que ele troque de item.
- A IA não chama a sugestão de "mínimo" e não anuncia que aceitaria menos.
- Item específico: o cliente leva o item pedido pelo valor combinado (vídeo de base 30 por R$ 16, por exemplo).
- "Me manda X que te mando algo à altura": `generate_pix` surpresa. O sistema escolhe fotos/vídeos que a pessoa ainda não tem, cujos preços base cabem no valor (R$ 16 → a foto de 15; R$ 50 → foto + vídeo). Não revela quais são; o Pix aparece como "Conteúdo exclusivo".
- Abaixo do mínimo: propõe o mínimo; nunca gera Pix abaixo.
- O valor só vale se o cliente disse (a IA não inventa). Sem teto: se o cliente quer pagar mais, paga.
- Combos nunca juntam um pack com itens que já estão dentro dele (fica com os itens pedidos).

Testes (IA real; L1–L8 + regressão do modo antigo):
- **Rodada final: L1–L8 todos passaram.**
- Regressão do modo de negociação: 1–14 + 8b passaram, e as 6 regras também.
- Problemas encontrados e corrigidos no caminho:
  - Oferta gravada com teto do modo fixo.
  - IA subindo duas vezes ao trocar de item.
  - IA dizendo "o mínimo que consigo é 25".
  - Combo "foto + vídeo + pack" com conteúdo repetido.
  - A primeira versão dessa correção tirava o item pedido em vez do pack.
- Conferências de teste ajustadas porque estavam erradas:
  - O cenário 4 confundiu "o pack não dá por 12" com oferta.
  - O 8b não aceitava reenviar o mesmo Pix.
  - O L7 contava o pack como 1 item.
  - L4/L7 esperavam Pix direto, mas a estratégia pedida é tentar subir antes.

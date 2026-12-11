# Gabi AI 1.0 — Fase 8: Integração geral e testes de ponta a ponta

Data: 11/12/2026 · Edge Function `motor` v46 · Rotas de teste: `/motor/test-e2e` (nova) + suítes das fases 4–7.

## Auditoria (antes de mexer)

**Módulos encontrados e onde vivem**

| Módulo | Arquivo(s) | Situação encontrada |
|---|---|---|
| Entrada WhatsApp | `waext.ts` (extensão), `whatsapp.ts` (Evolution), `telegram.ts` | Funcionando; deduplica mensagem pelo id do canal |
| Fila por contato | `engine.ts` `inbound` + `lead_inbox`/`lead_locks` | Funcionando; **faltava retomar mensagens após queda**; a leitura do lote não era atômica |
| Orquestrador / Core Intelligence | `brain.ts` `orchestrate` | Funcionando; validação das respostas espalhada e fraca (aceitava "pagamento confirmado" só porque `check_payment` rodou, mesmo pendente) |
| Persona / Conversa | `identity.ts`, prompt em `brain.ts` | Funcionando |
| Memória | `content.ts` + RPCs `get/save_customer_memory` | Só chave-valor permanente; sem validade, sem proteção contra contradição, sem filtro de dados sensíveis |
| Conteúdo | `content.ts`, `catalog.ts` | Funcionando |
| Vendas | `sales.ts`, `pricing.ts` | Funcionando |
| Pagamentos | `payment_adapter.ts`, `mp.ts` | Funcionando; **corrida: 3 pedidos de Pix simultâneos para a mesma oferta criavam 3 pedidos** |
| Entregas | `delivery.ts` | Funcionando; **pedidos sem autorização travavam a varredura** |
| Rastreabilidade | `agent_logs` | Sem identificador que ligasse mensagem → ferramentas → pedido → pagamento → entrega |
| Admin | `admin.ts`, `index.html` | Funcionando |

**Simulações existentes (só homologação):** Pix "teste_…" para contatos `000…` (nenhum WhatsApp real usa esse prefixo); mapas `testAiOverride`, `testFaults` e, nesta fase, `testToolFaults`/`testOpenAIFail` — só as rotas de teste preenchem; em produção estão sempre vazios.
**Evolution API:** código existente, mas não configurada no projeto (canal ativo = extensão).
**Mercado Pago:** integração existente; chave secreta do webhook ainda não cadastrada.
**Duplicidades:** nenhuma integração duplicada encontrada.

## 1. Mapa da arquitetura integrada

```
WhatsApp (extensão / Evolution) ─► webhook de entrada ─► dedupe por id da mensagem
  ─► identificação do cliente (lead único por canal) ─► conversa
  ─► fila por contato (trava + lote atômico; retomada pelo tick se o processo cair)
  ─► ORQUESTRADOR (trace_id novo)
       memória válida (permanente + temporária não vencida, avisos de desatualizada)
       + compras, pedido pendente, último pedido pago, negociação, estado da jornada  ← sempre do banco
       ─► IA (intenção, estado, decisão)
       ─► ferramenta pedida ─► VALIDAÇÃO CENTRAL (guard.ts): ferramenta existe? maioridade? contato bloqueado?
                                pedido é deste cliente? conteúdo existe? ─► ferramenta real (vendas/Pix/entrega…)
       ─► resposta ─► VALIDAÇÃO CENTRAL: afirma pagamento/entrega/Pix sem prova? valor não autorizado?
       ─► fila do WhatsApp ─► registro: interaction_traces + mensagens/decisões/pedidos com o mesmo trace_id
Mercado Pago ─► webhook ─► validação oficial (Fase 6) ─► pedido pago ─► Delivery Engine (Fase 7)
Tick (1/min): reconsulta pagamentos, varre entregas, retoma mensagens pendentes
```

## 2. Módulos conectados
Todos os 11 do documento: Core Intelligence, Persona, Conversa, Memória, Conteúdo, Vendas, Pagamentos, Entregas, WhatsApp, Supabase, Admin (configuração do agente usada em todos os testes: agente "Gabi Teste", modo valor livre, mínimo R$10).

## 3. Fluxos implementados
- **Orquestrador central com rastreabilidade:** cada interação gera um `trace_id` gravado em `interaction_traces` (intenções, estado, ação, ferramentas com resultado e tempo, bloqueios, respostas, pedidos e pagamentos ligados, desfecho, duração) e propagado para `messages`, `agent_logs` e `orders`. A função `get_trace(trace_id)` devolve tudo de uma vez (mensagens, decisões, pedido, pagamento, entregas). Sem argumentos de ferramenta e sem segredos.
- **Camada central de validação (`guard.ts`):** antes de qualquer ferramenta e antes de qualquer resposta (detalhes na seção 7).
- **Memória com regras (`memory.ts`):** permanente × temporária (resumo 30 dias, interesse do momento 3 dias, orçamento 14 dias), itens com +90 dias marcados como "possivelmente desatualizados", valor anterior guardado, troca de nome só com o cliente dizendo o novo nome, interesses acumulados, filtro de dados sensíveis (documento, cartão/conta, e-mail, telefone, endereço, senha, saúde, idade de menor). Compras, pedidos, negociações e estado continuam vindo do banco (sem cópia na memória). Nome, idade, orçamento e preferência ditos na mensagem são lidos pelo servidor, sem depender da IA.
- **Cliente recorrente:** contexto com último pedido pago e estado da entrega; nome garantido na primeira resposta quando volta depois de 6h+.
- **Recuperação:** mensagens que ficaram na fila porque o processo caiu são retomadas pelo tick; trava abandonada expira sozinha; leitura do lote atômica.
- **Concorrência de Pix:** reserva atômica da oferta enquanto o Pix é gerado.

## 4. Arquivos criados
- `supabase/functions/motor/guard.ts` — validação central
- `supabase/functions/motor/memory.ts` — Memory Engine
- `supabase/functions/motor/trace.ts` — rastreabilidade
- `supabase/functions/motor/teste2e.ts` — testes de ponta a ponta (rota `test-e2e`)
- `supabase/migrations/20261211140000_gabi_integracao.sql` — `interaction_traces`, `trace_id` em mensagens/decisões/pedidos, `get_trace`, colunas de validade/histórico da memória
- `supabase/migrations/20261211150000_gabi_offer_charge_lock.sql` — reserva da oferta
- `docs/gabi-ai-fase8-integracao.md`

## 5. Arquivos modificados
- `brain.ts` — trace por interação, validação central antes das ferramentas e das respostas, memória nova, preferência/orçamento lidos pelo servidor, último pedido pago no contexto, nome garantido para recorrente, ganchos de teste
- `engine.ts` — `drainInbox` (lote atômico), `resumeInbox` (retomada), trace da saudação inicial
- `content.ts` — `getMemory`/`saveMemory` usam o Memory Engine (mesma assinatura); `agentLog` grava `trace_id`
- `payment_adapter.ts` — reserva atômica da oferta em `createPayment`
- `delivery.ts` — pedido sem autorização espera 30 min em vez de travar a varredura
- `tick.ts` — retomada de mensagens pendentes
- `index.ts` — rota `test-e2e`

Contratos preservados: assinaturas de `getMemory`, `saveMemory`, `get_customer_memory`, endpoints e ferramentas da IA. Nenhum dado apagado; banco só recebeu acréscimos (a regra de chaves da memória foi recriada para aceitar 2 chaves temporárias novas).

## 6. Problemas encontrados
1. **3 pedidos de Pix simultâneos para a mesma oferta criavam 3 pedidos** (teste S.6).
2. **Varredura de entregas travada:** pedidos marcados "pago" sem pagamento oficial ficavam sempre na frente da fila e impediam outros de sair (pego pela suíte da Fase 7, teste 16).
3. **Validação de resposta fraca:** "pagamento confirmado" passava se a IA apenas consultou o status, mesmo pendente.
4. **Primeira versão da nova validação gerou falsos positivos:** "Já te enviei o Pix" era lido como entrega de conteúdo (5 respostas corretas trocadas por "Deixa eu conferir…"). E a checagem de conteúdo recusou um item válido que não estava no catálogo em memória.
5. **Cliente recorrente não era chamado pelo nome** (D.1).
6. **IA confundiu "chegou aqui?" com nova compra** e tentou gerar Pix do que o cliente já tinha (o backend recusou com `ja_adquirido`).
7. **Preferência nova não era salva** quando a IA não chamava a ferramenta (D.5).
8. **Mensagens perdidas se o processo caísse** entre receber e responder.
9. Isolamento dos testes: a suíte de conteúdo cria conteúdos temporários visíveis à mesma Gabi; rodando junto com as de vendas, a IA pode oferecer um item que some no meio da conversa.

## 7. Correções realizadas
| # | Correção |
|---|---|
| 1 | Reserva atômica da oferta (`charge_lock_until`); os outros pedidos esperam e recebem o mesmo Pix |
| 2 | Pedido sem autorização: espera 30 min e registra o motivo; a fila dos outros segue |
| 3 | Fatos comprovados: "pagamento confirmado" só com `APPROVED`; "enviado" só com SENT/DELIVERED; "aqui está o Pix" só com Pix gerado; valor em R$ só se vier do catálogo, das ferramentas ou do cliente (frase com valor inventado é removida) |
| 4 | Frase que fala de Pix/código não conta como entrega; conteúdo é conferido no banco (ativo no workspace) |
| 5 | Nome garantido na primeira resposta para quem volta (só nome dito/confirmado pelo cliente) |
| 6 | Contexto traz `last_paid_order` + regra: "chegou?" → consultar entrega, nunca gerar Pix de novo |
| 7 | Servidor lê "prefiro/curto mais/gosto mais de…" e guarda como preferência |
| 8 | Retomada no tick + lote atômico |
| 9 | Documentado; suíte de conteúdo roda separada |

Outras validações centrais: ferramenta inventada → recusada; pedido de outro cliente → recusado; `customer_id` diferente → recusado; maioridade obrigatória para preço, prévia, Pix e entrega; contato bloqueado sem ferramentas comerciais.

## 8. Testes executados
- **Unitários de integração (sem IA):** 14 — validação central e memória.
- **Ponta a ponta (IA real, entrada real pela rota da extensão):** cenários A (5 etapas), B (6), C (6), D (3), E (3).
- **Estresse/confiabilidade:** 8.
- **Regressão:** Entregas 18, Pagamentos 18, Conteúdo 15, Vendas 15 + unitários 6 + valor livre 8, Cérebro 16, Extensão 3.

## 9. Testes aprovados (versão final)
| Suíte | Resultado |
|---|---|
| Fase 8 — unitários | 14/14 |
| Cenário A — jornada completa | 9/9 etapas (A.1–A.20 + rastreabilidade) |
| Cenário B — negociação | 6/6 |
| Cenário C — pagamento não confirmado | 6/6 |
| Cenário D — recorrente | 3/3 |
| Cenário E — falha de entrega (com conversa) | 3/3 (+ suíte da Fase 7 para Evolution, timeout, parcial, duplicidade) |
| Estresse | 8/8 |
| Entregas (F7) | 18/18 |
| Pagamentos (F6) | 18/18 |
| Conteúdo (F4) | 15/15 |
| Vendas (F5) | 15/15 + 6/6 unitários + 8/8 valor livre |
| Cérebro (F3) | 16/16 |
| Extensão | 3/3 |

## 10. Testes reprovados
Nenhum na versão final. Reprovações durante o trabalho (todas corrigidas e reexecutadas): S.6, D.1, D.5, A.20, C.4 (erro do próprio teste: bot duplicado em execução paralela), U7 (regex), Entregas 16 (varredura travada), Vendas 1 e 5 (checagem de conteúdo), Vendas 13 (variação da IA; passou na reexecução).

## 11. Evidências dos resultados
- **Jornada A (trace `tr_68854ca2…` / pedido `or_f81feb6e3c59`, versão final):** Rafael → nome e idade gravados pelo servidor (origem `cliente_disse`) → busca real → "será que a gente não sobe um pouquinho pra R$ 20?" (subida única do valor livre) → "15 mesmo" → Pix gerado, pedido R$15 `pendente`, pagamento `PENDING`, Pix copia e cola igual ao do banco → webhook 200 → `APPROVED` → entrega `ACCEPTED` → extensão confirma → `DELIVERED`; `get_trace` mostra mensagens, pedido, pagamento e entrega do mesmo trace.
- **Negociação:** "faço 5 reais" → sem Pix, sem pedido; "só tenho 3" → "a partir de 10"; "desisti" → "Se mudar de ideia, é só chamar!" (oferta `REJECTED`, nenhum pedido).
- **Pagamento:** "já paguei" e comprovante → nada liberado; gateway com erro → nada liberado; pagamento aprovado sem webhook → reconsulta oficial (`source: tool`) libera; expirado → nada liberado.
- **Recorrente:** "Oi, Marcos!…"; não reoferece a foto já comprada; "curto mais vídeo" → memória `preferences` + interesses anteriores mantidos.
- **Validação central em produção de teste:** 5 respostas barradas por afirmar algo sem prova (todas falsos positivos de "enviei o Pix" — corrigido), 3 ids de pedido inexistentes e 3 conteúdos inexistentes recusados.
- **Estresse:** 3 mensagens simultâneas → 1 resposta para o lote; mensagem repetida pelo canal → 1 registro, 1 resposta; 5 clientes simultâneos → 5 respostas, cada uma no seu chat; falha de ferramenta → erro registrado e nenhum preço inventado; OpenAI fora → "Só um instante…" + desfecho `sem_resposta_do_modelo`; trava abandonada não bloqueia; mensagem pendente retomada pelo tick; 3 Pix simultâneos → 1 pedido.

## 12. Riscos e limitações
- **A IA ainda pode enfeitar descrições** (ex.: disse que o vídeo tem "som"). Preços, pagamento, Pix e entrega são barrados pelo servidor; textos descritivos não.
- **A IA às vezes subestima o estado:** respondeu "já vou garantir que a foto chegue" quando já estava entregue, sem consultar a entrega (não é falso, mas impreciso).
- **Validação por padrões de texto:** cobre as formas comuns de afirmar pagamento/entrega/Pix; frases muito diferentes podem escapar. Os fatos (banco) continuam corretos em qualquer caso.
- **Extensão do WhatsApp:** depende do Chrome aberto; risco de bloqueio do número com volume alto.
- **Varredura de entregas:** até 10 pedidos por minuto; com fila muito grande, atrasa.
- **Testes com IA real variam** de uma execução para outra; os testes conferem o banco e as regras, não o texto exato.
- **Conteúdo adulto:** a confirmação de idade é declaração do cliente (não há verificação documental). A garantia de que os conteúdos são próprios/autorizados depende do cadastro feito por você.

## 13. Funcionalidades — classificação

| Funcionalidade | Classificação |
|---|---|
| Receber mensagem (extensão) e deduplicar | IMPLEMENTADA E TESTADA |
| Receber mensagem (Evolution API) | IMPLEMENTADA, MAS NÃO TESTADA (Evolution não configurada) |
| Fila por contato, concorrência, retomada após queda | IMPLEMENTADA E TESTADA |
| Orquestrador central + rastreabilidade ponta a ponta | IMPLEMENTADA E TESTADA |
| Validação central (ferramentas e respostas) | IMPLEMENTADA E TESTADA |
| Persona e conversa natural | IMPLEMENTADA E TESTADA |
| Memória (temporária/permanente, contradição, privacidade, desatualizada) | IMPLEMENTADA E TESTADA |
| Cliente recorrente | IMPLEMENTADA E TESTADA |
| Inventário real (fotos, vídeos, packs) | IMPLEMENTADA E TESTADA |
| Preço autorizado e negociação (valor livre) | IMPLEMENTADA E TESTADA |
| Negociação no modo proposta | IMPLEMENTADA E TESTADA (suíte de vendas) |
| Pedido + Pix (homologação) | IMPLEMENTADA E TESTADA |
| Pix real no Mercado Pago | BLOQUEADA POR DEPENDÊNCIA (teste real de R$1 a seu cargo) |
| Webhook com assinatura do Mercado Pago | BLOQUEADA POR DEPENDÊNCIA (chave secreta não cadastrada) |
| Confirmação oficial do pagamento / reconsulta | IMPLEMENTADA E TESTADA |
| Entrega pela extensão (fila, confirmação, lido) | IMPLEMENTADA E TESTADA (simulando a extensão; extensão 1.5.0 instalada no seu Chrome: não verificada) |
| Entrega pela Evolution | IMPLEMENTADA, MAS NÃO TESTADA contra servidor real |
| Reenvio, falhas, idempotência | IMPLEMENTADA E TESTADA |
| Suporte humano | IMPLEMENTADA E TESTADA |
| Painel com trace por conversa | PARCIALMENTE IMPLEMENTADA (dados e `get_trace` prontos; tela no painel não feita) |
| Bot real `ag_dxnbktk` | BLOQUEADA POR DEPENDÊNCIA (agente precisa ser salvo no painel) |

**O sistema não está pronto para produção** enquanto não houver: (1) um Pix real de R$1 ponta a ponta no seu WhatsApp com a extensão 1.5.0; (2) a chave secreta do webhook cadastrada; (3) o agente real salvo. O fluxo completo está validado em homologação.

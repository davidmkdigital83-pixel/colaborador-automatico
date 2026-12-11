# Gabi AI 1.0 — Fase 4: Content Engine

Data: 11/12/2026 · Motor publicado: commit `fb81a26` (Supabase, função `motor`, versão 20) · Migração `20261211080000_gabi_content_engine.sql`

## Auditoria (o que já existia e foi reaproveitado)
- `contents` (FOTO/VÍDEO/PACK, preço, mínimo, status, disponível, prévia).
- `content_pack_items` (itens do pack).
- `order_items`, `deliveries` (com `unique (pedido, arquivo)`).
- Bucket privado `conteudo` com regras por conta.
- `content.ts` (entrega).

Nada foi recriado, apagado ou renomeado. O motor do Mercado Pago não foi tocado.

## O que entrou

| Item do pedido | Implementação |
|---|---|
| 2. Content Manager | `contents` + campos novos `promo_price_cents`, `promo_until`, `duration_seconds`, `size_bytes`, e `updated_at` automático. A visão `gabi_contents` mostra tudo com os nomes da especificação (content_id, content_type, title, original_price, minimum_price, availability_status…). |
| 3. Photo Engine | `search_photos`, `get_photo_details`, `get_photo_preview`, `get_photo_file` (em `catalog.ts`). |
| 4. Video Engine | `search_videos`, `get_video_details`, `get_video_preview`, `get_video_file`. A duração é lida do próprio arquivo no painel. |
| 5. Pack Engine | `search_packs`, `get_pack_details`, `get_pack_items`, `calculate_pack_value` (soma dos avulsos e economia). Uma trava no banco só aceita foto/vídeo da mesma conta dentro de um pack. A entrega não duplica arquivos, mesmo comprando o pack e um item dele juntos. |
| 6. Content Selector | `selectContent()`. Considera: pedido (palavras), tipo, preferências da memória, preço vigente, disponibilidade, compras anteriores (não reoferece) e o que já foi mostrado (vai para o fim). Se nada cabe no orçamento, devolve as alternativas mais baratas. Sem correspondência, avisa em vez de inventar. |
| 7. Pricing Engine | `priceOf()` / `evaluateProposal()`. Preço vigente = promoção autorizada (dentro da validade) ou original. O banco recusa promoção abaixo do mínimo ou acima do preço. A IA nunca altera preço no banco. `calculate_offer` passou a sugerir alternativas dentro do valor oferecido quando chega ao mínimo. |
| 8. Preview Engine | Tabela `content_previews` (preview_id, content_id, storage_path, preview_type, status). Uma trava no banco impede usar o arquivo completo de um conteúdo pago como prévia, e o contrário também. As prévias soltas antigas continuam funcionando. |
| 9. Storage Manager | `signFile()`: confere se o caminho é da conta e se o arquivo existe (`content_file_exists`, só o servidor chama). Gera o link assinado de 30 min e registra o acesso em `content_access_log`. A IA nunca recebe caminho, chave ou mínimo. |
| 10. Controle de aquisições | Visão `content_acquisitions` (pedidos pagos, com o pack expandido em arquivos). `getContentFile` só libera com pedido pago. `runDeliveries` agora confere de novo que o pedido está pago antes de enviar qualquer arquivo. |
| 11. Tool Router | Ferramentas: search_content (seletor), search_photos, search_videos, search_packs, get_content_details, get_pack_details, calculate_offer, get_content_preview. Todas validam idade (+18), parâmetros e ids, e devolvem respostas estruturadas. |
| Painel | Conteúdos: preço promocional com validade, prévia vinculada por conteúdo (enviar, pausar), duração e selo "com prévia". Entregas: aba nova **Acessos a arquivos** (liberado ou negado, com motivo). |

## Testes obrigatórios — rota `/motor/test-content` (sem cobrança; contato 000…)

Primeira execução: 14/15. O teste 3 tinha a conferência invertida no próprio teste (a recusa funcionou). Corrigido, a segunda execução deu **15/15**:

| # | Teste | Resultado verificado |
|---|---|---|
| 1 | Cadastro de foto | Criada. Preço vigente R$ 15 (promoção) sobre R$ 20. Promoção abaixo do mínimo recusada pelo banco. |
| 2 | Cadastro de vídeo | Criado com duração de 42 s. |
| 3 | Cadastro de pack | Pack com foto + vídeo. Pack dentro de pack recusado ("um pack só pode conter fotos e vídeos"). |
| 4 | Consulta por identificador | Encontrado. Id inválido e id inexistente retornam vazio. |
| 5 | Consulta por tipo | Fotos, vídeos e packs separados corretamente. |
| 6 | Consulta por preço | "Até R$ 16" traz a foto em promoção e exclui o vídeo de R$ 35. |
| 7 | Seleção de conteúdo | "Praia" só traz itens de praia. "Lingerie" encontra a foto certa. Orçamento de R$ 5 marca insuficiente e oferece alternativa. "Astronauta" não tem correspondência. Nada de caminho ou mínimo na resposta. |
| 8 | Consulta de prévia | O link assinado é da prévia, não do arquivo completo. Cadastrar o arquivo completo como prévia foi recusado. Vídeo sem prévia retorna "sem prévia". |
| 9 | Arquivo inexistente | `conteudo_inexistente` para arquivo e prévia; pack inexistente retorna nulo. |
| 10 | Arquivo indisponível | Pausado some da busca e da seleção; continua consultável pelo id como "pausado". |
| 11 | Conteúdo já adquirido | Pack pago dá direito aos 2 arquivos. O pack não é reoferecido. A foto do pack é liberada. |
| 12 | Acesso não autorizado | Pedido pendente e outro cliente: negado e registrado. API pública: 0 linhas. URL pública: 400. Download sem login: 400. Função de Storage pela chave pública: 401. |
| 13 | Pack com múltiplos arquivos | 2 itens exatos. Avulsos R$ 50 × pack R$ 45, economia R$ 5. Comprando pack + foto avulsa: 2 entregas, sem duplicar. Repetir não cria nada. |
| 14 | Arquivo removido do Storage | Existia e depois deixou de existir. Nenhum link gerado (`arquivo_ausente`), motivo registrado. |
| 15 | Recuperação de arquivos privados | Link assinado: 200, bytes idênticos ao original. Link adulterado: 400. Validade de 30 min. Acesso registrado. |

Conferência extra do Pricing Engine (foto + vídeo, vigente R$ 50, mínimo R$ 37):
- R$ 30: recusado (abaixo do mínimo).
- R$ 40: aceito.
- R$ 99,99: limitado a R$ 50.

**Regressão da Fase 3:** os 16 cenários de conversa foram rodados de novo com a IA real: **16/16**. Nos cenários 5–7, a IA passou a usar as ferramentas específicas (`search_photos`, `search_videos`, `search_packs`), e a conferência do teste foi atualizada para aceitá-las.

## Limitações e pendências (sem esconder)
- A duração do vídeo é lida no navegador ao enviar. Vídeos cadastrados antes desta fase ficam sem duração até serem reenviados.
- A seleção usa palavras do título e da descrição. Uma descrição pobre gera seleção pobre: vale descrever bem cada conteúdo.
- A IA ainda às vezes presume gênero ("fica tranquila").
- Dados de teste criados nesta fase (arquivados, invisíveis para a IA): 12 conteúdos "[TESTE F4…]", 2 prévias, 13 arquivos `teste-…` no Storage e 4 pedidos `teste-f4-…`. A remoção definitiva depende de autorização.

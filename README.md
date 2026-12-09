# Colaborador Automático

Plataforma da D10 Companny para criar agentes de vendas no Telegram e no WhatsApp: fluxos de venda (roteiro ou IA), planos e packs, Pix, entrega automática do acesso, relatórios, mailing, rastreio, afiliados e indicações.

## Onde está cada coisa

| Caminho | O que é |
| --- | --- |
| `index.html` | O painel inteiro (telas, lógica, simulador de conversa) |
| `vendor/` | Biblioteca do Supabase (cópia local, sem depender de CDN) |
| `supabase/migrations/` | Esquema do banco, na ordem em que foi aplicado |
| `docs/especificacao.md` | Mapa de módulos, arquitetura e roadmap |
| `vercel.json` | Configuração de publicação na Vercel |

## Serviços

- **Supabase:** projeto `colaborador-automatico` (`ovpajpdifewkyiwzdyct`, região São Paulo). Login por e-mail e senha, tabela `workspaces` com o estado de cada conta, 11 tabelas espelho (agents, products, orders, leads…) com RLS por usuário e bucket `galeria` no Storage.
- **Vercel:** projeto `colaborador-automatico`, site estático (sem build).

A chave usada no `index.html` é a chave **publicável** do Supabase. Ela pode ficar no navegador: o que protege os dados são as políticas RLS.

## O que já funciona

- Cadastro, login, "esqueci minha senha" e sair
- Todas as telas, salvando na nuvem: cada usuário vê só os próprios dados
- Galeria com upload para o Supabase Storage
- Simulador de conversa (roteiro e IA) com Pix simulado

## O que falta (Fase 1)

- Motor dos bots: receber webhooks do Telegram/WhatsApp e responder pelo fluxo ou pela IA
- Pix real por gateway com split, e entrega do acesso
- E-mail de confirmação real: hoje o cadastro confirma automaticamente (`auto_confirm_email`). Antes de vender, configure em Supabase → Authentication → URL Configuration o endereço do site, ligue a confirmação de e-mail e remova esse gatilho.

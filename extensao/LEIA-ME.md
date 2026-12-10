# Extensão "Colaborador Automático — WhatsApp"

Liga o WhatsApp Web aberto no Chrome aos agentes do Colaborador Automático. Sem API e sem servidor.

## Instalar
1. Baixe `colaborador-whatsapp.zip` (Minhas Contas → Conectar WhatsApp → WhatsApp direto) e extraia.
2. Chrome → `chrome://extensions` → ligue **Modo do desenvolvedor** → **Carregar sem compactação** → escolha a pasta.
3. Abra `web.whatsapp.com` e entre com o número.
4. Clique no ícone **CA**, cole o código de conexão gerado no painel e clique em **Salvar**.

## Como funciona
- Mensagem recebida → a extensão envia para o motor (`/functions/v1/motor/waext`) → o agente responde.
- Lembretes, recuperação de Pix, postagens e mailings ficam na fila `wa_outbox`; a extensão busca a cada 6 s.
- Se você responder um cliente à mão, o bot pausa naquela conversa (aparece em Conversas como "humano").
- "Palavra de início": se preenchida, só contatos novos que mandarem essa palavra entram no funil.
- Funciona só com a aba do WhatsApp Web aberta e o computador ligado.

Usa a biblioteca aberta WA-JS (WPPConnect, licença Apache-2.0 — ver LICENSE-wa-js.txt).
Conexão não oficial: use um número dedicado e evite disparos em massa.

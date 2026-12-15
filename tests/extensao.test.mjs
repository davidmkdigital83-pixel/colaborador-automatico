// Teste da extensão (page.js) com um WhatsApp Web simulado: envio com marca, verificação e confirmações de entrega/leitura.
// Rodar: node --test tests/extensao.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

function boot() {
  const posted = [], sent = [], handlers = {}, listeners = [];
  const chatMsgs = [];
  const WPP = {
    isFullReady: true, conn: { isAuthenticated: () => true, getMyUserId: () => ({ _serialized: "5511999@c.us" }) },
    group: { getAllGroups: async () => [] },
    on: (ev, fn) => { handlers[ev] = fn; },
    chat: {
      markIsRead: async () => {}, markIsComposing: async () => {}, markIsRecording: async () => {},
      sendFileMessage: async (chat, dataUrl, opts) => { const id = { _serialized: `true_${chat}_MSG${sent.length + 1}` }; sent.push({ chat, opts, id: id._serialized }); chatMsgs.push({ id: { ...id, fromMe: true }, caption: opts.caption }); return { id }; },
      sendTextMessage: async (chat, text) => { const id = { _serialized: `true_${chat}_TXT${sent.length + 1}` }; sent.push({ chat, text, id: id._serialized }); return { id }; },
      getMessages: async () => chatMsgs,
    },
  };
  const store = {};
  const window = {
    WPP, localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    postMessage: (m) => posted.push(m),
    addEventListener: (_t, fn) => listeners.push(fn),
  };
  window.window = window;
  const ctx = vm.createContext({ window, WPP, localStorage: window.localStorage, setTimeout: (f) => setTimeout(f, 0), console, Promise, JSON, Math, Date, String, Number, Set, Map, Array });
  vm.runInContext(readFileSync(new URL("../extensao/page.js", import.meta.url), "utf8"), ctx);
  const toPage = (type, data) => listeners.forEach((fn) => fn({ source: window, data: { __colab_auto: 1, dir: "toPage", type, data } }));
  const flush = () => new Promise((r) => setTimeout(r, 20));
  return { posted, sent, handlers, toPage, flush, chatMsgs, typingMs: (t, w) => window.__colabTypingMs(t, w) };
}
const wait = async (b, pred, n = 200) => { for (let i = 0; i < n; i++) { if (pred()) return; await b.flush(); } throw new Error("tempo esgotado"); };

test("envia arquivo de entrega com a marca na legenda e devolve o id da mensagem", async () => {
  const b = boot();
  await wait(b, () => b.posted.some((p) => p.type === "ready"));
  b.toPage("send", [{ id: 1, chat_id: "5511888@c.us", payload: { media: [{ dataUrl: "data:image/png;base64,AAA", type: "foto" }], caption: "⁣​‌", deliveryId: "d1", presence: "nenhum" } }]);
  await wait(b, () => b.posted.some((p) => p.type === "acks"));
  const acks = JSON.parse(JSON.stringify(b.posted.find((p) => p.type === "acks").data));
  assert.equal(b.sent[0].opts.caption, "⁣​‌");
  assert.deepEqual(acks, [{ id: 1, ok: true, msgId: b.sent[0].id }]);
});

test("verificação: acha a marca na conversa (não reenvia) e informa quando não acha", async () => {
  const b = boot();
  await wait(b, () => b.posted.some((p) => p.type === "ready"));
  b.chatMsgs.push({ id: { _serialized: "true_x_OLD", fromMe: true }, caption: "⁣MARCA" });
  b.toPage("send", [{ id: 7, chat_id: "x", payload: { verify: { deliveryId: "d7", marker: "⁣MARCA" } } }, { id: 8, chat_id: "x", payload: { verify: { deliveryId: "d8", marker: "⁣OUTRA" } } }]);
  await wait(b, () => b.posted.some((p) => p.type === "acks"));
  const acks = JSON.parse(JSON.stringify(b.posted.find((p) => p.type === "acks").data));
  assert.deepEqual(acks, [{ id: 7, ok: true, msgId: "true_x_OLD", verified: true }, { id: 8, ok: true, msgId: null, verified: false }]);
  assert.equal(b.sent.length, 0, "verificação não envia nada");
});

test("repassa 'entregue' e 'lido' só das mensagens de entrega", async () => {
  const b = boot();
  await wait(b, () => b.posted.some((p) => p.type === "ready"));
  b.toPage("send", [{ id: 2, chat_id: "y", payload: { media: [{ dataUrl: "data:video/mp4;base64,AAA", type: "video" }], caption: "⁣M", deliveryId: "d2" } }]);
  await wait(b, () => b.posted.some((p) => p.type === "acks"));
  const mine = b.sent[0].id;
  b.handlers["chat.msg_ack_change"]({ ack: 1, ids: [{ _serialized: mine }] });          // só servidor: ignora
  b.handlers["chat.msg_ack_change"]({ ack: 2, ids: [{ _serialized: mine }, { _serialized: "outra" }] });
  b.handlers["chat.msg_ack_change"]({ ack: 3, ids: [{ _serialized: mine }] });
  const macks = JSON.parse(JSON.stringify(b.posted.filter((p) => p.type === "mack").map((p) => p.data)));
  assert.deepEqual(macks, [{ ids: [mine], ack: 2 }, { ids: [mine], ack: 3 }]);
});

test("digitando: ritmo de gente, com teto, descontando a espera do cliente", async () => {
  const b = boot();
  await wait(b, () => b.posted.some((p) => p.type === "ready"));
  const ms = b.typingMs;
  assert.equal(ms("oi", 0), 644);                       // curtinha
  assert.equal(ms("x".repeat(100), 0), 2800);           // 100 caracteres
  assert.equal(ms("x".repeat(500), 0), 3500);           // teto
  assert.equal(ms("x".repeat(100), 2000), 800);         // já esperou 2 s: digita só o que falta
  assert.equal(ms("x".repeat(100), 9000), 400);         // esperou muito: mínimo para parecer natural
});

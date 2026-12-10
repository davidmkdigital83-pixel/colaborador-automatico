// Roda dentro do WhatsApp Web (mundo da página). Usa a biblioteca aberta WA-JS (WPPConnect, Apache-2.0).
(function () {
  const TAG = '__colab_auto';
  const out = (type, data) => window.postMessage({ [TAG]: 1, dir: 'toExt', type, data }, '*');
  const wid = (x) => (x ? x._serialized || String(x) : '');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mine = new Map(); // "chat|texto" enviados pelo bot (para não confundir com resposta manual)
  const mark = (chat, text) => { mine.set(chat + '|' + (text || '').trim(), Date.now()); for (const [k, t] of mine) if (Date.now() - t > 120000) mine.delete(k); };
  const isMine = (chat, text) => mine.has(chat + '|' + (text || '').trim());
  let started = false;

  async function hello() {
    try {
      const me = WPP.conn.getMyUserId();
      let groups = [];
      try {
        groups = (await WPP.group.getAllGroups()).filter(Boolean).map((g) => ({ id: wid(g.id), name: g.name || g.formattedTitle || '', size: g.groupMetadata?.participants?.length ?? null }));
      } catch (e) {}
      out('hello', { me: { id: wid(me), name: 'WhatsApp Web' }, groups });
    } catch (e) { out('log', 'hello: ' + e.message); }
  }

  function start() {
    if (started) return; started = true;
    WPP.on('chat.new_message', (msg) => {
      try {
        if (msg.isNewMsg === false) return;
        const fromMe = !!msg.id?.fromMe;
        const chat = wid(msg.id?.remote) || wid(fromMe ? msg.to : msg.from);
        if (!chat || chat.endsWith('@g.us') || chat.includes('broadcast') || chat.endsWith('@newsletter')) return;
        const text = msg.type === 'chat' ? msg.body || '' : msg.caption || '';
        if (fromMe) { if (!isMine(chat, text) && text) out('mine', { chat, text }); return; }
        out('msg', { from: chat, name: msg.notifyName || msg.senderObj?.pushname || msg.senderObj?.name || '', text, type: msg.type });
      } catch (e) { out('log', 'evento: ' + e.message); }
    });
    hello();
    out('ready', {});
  }

  async function sendItems(items) {
    const results = [];
    for (const it of items || []) {
      const chat = it.chat_id; const p = it.payload || {};
      try {
        if (p.photoBase64) {
          mark(chat, p.caption || '');
          await WPP.chat.sendFileMessage(chat, 'data:image/png;base64,' + p.photoBase64, { type: 'image', caption: p.caption || undefined, createChat: true });
          await sleep(1200);
        }
        for (const m of p.media || []) {
          if (!m.dataUrl) continue;
          mark(chat, '');
          await WPP.chat.sendFileMessage(chat, m.dataUrl, { type: 'auto-detect', createChat: true });
          await sleep(1200);
        }
        if (p.text) {
          mark(chat, p.text);
          await WPP.chat.sendTextMessage(chat, p.text, { createChat: true });
        }
        results.push({ id: it.id, ok: true });
      } catch (e) { results.push({ id: it.id, ok: false, error: String(e?.message || e) }); }
      await sleep(1500 + Math.random() * 1500); // ritmo humano, reduz risco de bloqueio
    }
    out('acks', results);
  }

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || !d[TAG] || d.dir !== 'toPage') return;
    if (d.type === 'send') sendItems(d.data);
    if (d.type === 'hello') hello();
  });

  (async () => {
    for (let i = 0; i < 600; i++) {
      if (window.WPP && WPP.isFullReady && WPP.conn?.isAuthenticated?.()) return start();
      await sleep(2000);
    }
  })();
})();

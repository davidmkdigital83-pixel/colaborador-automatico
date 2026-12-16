// Roda dentro do WhatsApp Web (mundo da página). Usa a biblioteca aberta WA-JS (WPPConnect, Apache-2.0).
(function () {
  // uma única cópia por aba: se a extensão for recarregada sem recarregar a aba, a segunda cópia não entra
  // (duas cópias ouviriam o mesmo pedido de envio e a mensagem sairia duplicada)
  if (window.__colabPageLoaded) return; window.__colabPageLoaded = true;
  const TAG = '__colab_auto';
  const out = (type, data) => window.postMessage({ [TAG]: 1, dir: 'toExt', type, data }, '*');
  const wid = (x) => (x ? x._serialized || String(x) : '');
  // pausa medida pelo serviço da extensão: o Chrome atrasa timers de abas em segundo plano (até 1 min),
  // o que deixava o "digitando…" e os envios parados. Se o serviço não responder, cai no timer comum.
  const waits = new Map(); let wid0 = 0;
  const sleep = (ms) => new Promise((r) => {
    const id = ++wid0; let done = false;
    const fin = () => { if (done) return; done = true; waits.delete(id); r(); };
    waits.set(id, fin);
    out('sleep', { id, ms });
    setTimeout(fin, ms + 60000); // reserva: nunca fica preso
  });
  const mine = new Map(); // "chat|texto" enviados pelo bot (para não confundir com resposta manual)
  const key = (chat, text) => chat + '|' + String(text || '').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, '').trim().slice(0, 200);
  const mark = (chat, text) => { mine.set(key(chat, text), Date.now()); for (const [k, t] of mine) if (Date.now() - t > 180000) mine.delete(k); };
  const isMine = (chat, text) => mine.has(key(chat, text));
  const PLACEHOLDER = { ptt: '(enviou um áudio)', audio: '(enviou um áudio)', image: '(enviou uma imagem)', video: '(enviou um vídeo)', document: '(enviou um arquivo)', sticker: '(enviou uma figurinha)', location: '(enviou uma localização)', vcard: '(enviou um contato)' };
  let started = false;
  // ids das mensagens de entrega (para repassar "entregue"/"lido" do WhatsApp ao motor)
  const TRACK = '__colab_track';
  const tracked = new Set((() => { try { return JSON.parse(localStorage.getItem(TRACK) || '[]'); } catch (e) { return []; } })());
  const track = (id) => { if (!id) return; tracked.add(id); try { localStorage.setItem(TRACK, JSON.stringify([...tracked].slice(-300))); } catch (e) {} };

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
        if (['e2e_notification', 'notification_template', 'gp2', 'call_log', 'protocol', 'ciphertext', 'revoked'].includes(msg.type)) return;
        let text = msg.type === 'chat' ? msg.body || '' : msg.caption || '';
        if (fromMe) { const vis = String(text || '').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\s]/g, ''); if (vis && !isMine(chat, text)) out('mine', { chat, text }); return; }
        if (!text) text = PLACEHOLDER[msg.type] || '';
        if (!text) return;
        inbound(msg, chat, text).catch((e) => out('log', 'entrada: ' + e.message));
      } catch (e) { out('log', 'evento: ' + e.message); }
    });
    // confirmações do WhatsApp: 2 = entregue no aparelho, 3 = lido, 4 = reproduzido
    WPP.on('chat.msg_ack_change', (e) => {
      try {
        const ids = (e?.ids || []).map((x) => wid(x)).filter((id) => tracked.has(id));
        if (ids.length && Number(e.ack) >= 2) out('mack', { ids, ack: Number(e.ack) });
      } catch (err) { out('log', 'ack: ' + err.message); }
    });
    hello();
    out('ready', {});
  }

  // Mensagem recebida: junta os sinais de entrada (veio de anúncio? contato salvo? conversa antiga?) e o áudio, se for o caso
  async function inbound(msg, chat, text) {
    const ad = msg.ctwaContext || msg.ctwaContextData || null; // clique em anúncio "enviar mensagem no WhatsApp"
    const fromAd = !!(ad && (ad.sourceUrl || ad.sourceId || ad.title || ad.description));
    let isContact = false, hasHistory = false;
    try { isContact = !!(msg.senderObj?.isMyContact || msg.senderObj?.isAddressBookContact); } catch (e) {}
    try {
      const prev = await WPP.chat.getMessages(chat, { count: 20 });
      const t0 = (msg.t || Date.now() / 1000) - 600; // mensagens de mais de 10 min antes desta = conversa antiga
      hasHistory = (prev || []).some((m) => m && wid(m.id) !== wid(msg.id) && (m.t || 0) < t0 && !['e2e_notification', 'notification_template', 'gp2', 'call_log', 'protocol', 'ciphertext'].includes(m.type));
    } catch (e) {}
    let audio = null;
    if ((msg.type === 'ptt' || msg.type === 'audio') && (msg.duration || 0) <= 180) {
      try {
        const blob = await WPP.chat.downloadMedia(msg.id);
        if (blob && blob.size <= 3 * 1024 * 1024) audio = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(blob); });
      } catch (e) { out('log', 'áudio: ' + e.message); }
    }
    out('msg', { from: chat, name: msg.notifyName || msg.senderObj?.pushname || msg.senderObj?.name || '', text, type: msg.type, msgId: wid(msg.id),
      fromAd, adTitle: fromAd ? String(ad.title || ad.description || '').slice(0, 120) : '', isContact, hasHistory, audio, audioSecs: msg.duration || null });
  }

  // Envio em fila única: uma mensagem por vez, na ordem, com "digitando…" e ritmo de pessoa
  let queue = Promise.resolve();
  function enqueue(items) { queue = queue.then(() => sendItems(items)).catch((e) => out('log', 'fila: ' + e.message)); }

  // "digitando…" com ritmo de gente, descontando o tempo que a pessoa já esperou (juntar mensagens + IA)
  function typingMs(text, waited) { return Math.max(400, Math.min(3500, 600 + String(text || '').length * 22) - (Number(waited) || 0)); }
  window.__colabTypingMs = typingMs;
  async function typing(chat, text, presence, waited) {
    const ms = typingMs(text, waited);
    if (presence !== 'nenhum') {
      try { presence === 'gravando' ? await WPP.chat.markIsRecording(chat, ms) : await WPP.chat.markIsComposing(chat, ms); } catch (e) {}
    }
    await sleep(ms);
  }

  async function sendItems(items) {
    const results = [];
    for (const it of items || []) {
      const chat = it.chat_id; const p = it.payload || {};
      try {
        if (p.verify) { // o motor não recebeu a confirmação de um envio: procura a marca na conversa antes de reenviar
          let found = null;
          try {
            const msgs = await WPP.chat.getMessages(chat, { count: 80 });
            const m = (msgs || []).find((x) => x?.id?.fromMe && p.verify.marker && String(x.caption || '').includes(p.verify.marker));
            if (m) found = wid(m.id);
          } catch (e) { results.push({ id: it.id, ok: false, error: 'verificação: ' + (e?.message || e) }); continue; }
          if (found) track(found);
          results.push({ id: it.id, ok: true, msgId: found, verified: !!found });
          continue;
        }
        if (p.removeFrom) { // plano venceu: remove a pessoa do grupo
          await WPP.group.removeParticipants(p.removeFrom, [chat]);
          results.push({ id: it.id, ok: true }); continue;
        }
        if (p.inviteGroup) { // pagamento aprovado: envia o link do grupo
          const code = await WPP.group.getInviteCode(p.inviteGroup);
          p.text = String(p.text || '{link}').replace('{link}', 'https://chat.whatsapp.com/' + code);
        }
        try { await WPP.chat.markIsRead(chat); } catch (e) {}
        if (p.text && !p.photoBase64) { await typing(chat, p.text, p.presence, p.waited); }
        if (p.photoBase64) {
          mark(chat, p.caption || '');
          await WPP.chat.sendFileMessage(chat, 'data:image/png;base64,' + p.photoBase64, { type: 'image', caption: p.caption || undefined, createChat: true });
          await sleep(1200);
        }
        let sentId = null;
        for (const m of p.media || []) {
          if (!m.dataUrl) throw new Error('arquivo não baixado');
          mark(chat, p.caption || '');
          // a legenda leva a marca invisível da entrega (permite verificar sem reenviar); WA-JS espera a confirmação do servidor
          const r = await WPP.chat.sendFileMessage(chat, m.dataUrl, { type: 'auto-detect', caption: p.caption || undefined, createChat: true });
          sentId = wid(r?.id) || sentId;
          if (p.deliveryId) track(sentId);
          await sleep(1200);
        }
        if (p.text) {
          mark(chat, p.text);
          const r = await WPP.chat.sendTextMessage(chat, p.text, { createChat: true });
          sentId = wid(r?.id) || sentId;
        }
        results.push({ id: it.id, ok: true, msgId: sentId });
      } catch (e) { results.push({ id: it.id, ok: false, error: String(e?.message || e) }); }
      await sleep(400 + Math.random() * 500);
    }
    out('acks', results);
  }

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || !d[TAG] || d.dir !== 'toPage') return;
    if (d.type === 'send') enqueue(d.data);
    if (d.type === 'hello') hello();
    if (d.type === 'woke') { const f = waits.get(d.data?.id); if (f) f(); }
  });

  (async () => {
    for (let i = 0; i < 1800; i++) {
      if (window.WPP && WPP.isFullReady && WPP.conn?.isAuthenticated?.()) return start();
      await sleep(2000);
    }
  })();
})();

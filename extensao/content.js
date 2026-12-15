// Ponte entre a página do WhatsApp Web e o serviço da extensão.
const TAG = '__colab_auto';
const toPage = (type, data) => window.postMessage({ [TAG]: 1, dir: 'toPage', type, data }, '*');
let alive = true;
const bg = (msg) => new Promise((res) => {
  if (!alive) return res({ error: 'extensão recarregada' });
  try { chrome.runtime.sendMessage(msg, (r) => { if (chrome.runtime.lastError) return res({ error: chrome.runtime.lastError.message }); res(r || {}); }); }
  catch (e) { alive = false; res({ error: e.message }); } // extensão foi atualizada: recarregue a aba
});
let ready = false;
const deliver = (r) => { if (r?.out?.length) toPage('send', r.out); };

window.addEventListener('message', async (ev) => {
  const d = ev.data;
  if (ev.source !== window || !d || !d[TAG] || d.dir !== 'toExt') return;
  if (d.type === 'ready') ready = true;
  if (d.type === 'hello') bg({ op: 'hello', ...d.data });
  if (d.type === 'msg') deliver(await bg({ op: 'msg', ...d.data })); // cada contato é atendido em paralelo
  if (d.type === 'mine') bg({ op: 'mine', ...d.data });
  if (d.type === 'acks') bg({ op: 'ack', results: d.data });
  if (d.type === 'mack') bg({ op: 'mack', ...d.data });
  if (d.type === 'log') console.log('[Colaborador Automático]', d.data);
  if (d.type === 'sleep') { const id = d.data?.id; const ms = Math.min(Number(d.data?.ms) || 0, 30000);
    if (!alive) { setTimeout(() => toPage('woke', { id }), ms); }
    else try { chrome.runtime.sendMessage({ op: 'sleep', ms }, () => { void chrome.runtime.lastError; toPage('woke', { id }); }); } catch (e) { setTimeout(() => toPage('woke', { id }), ms); } }
});

// Busca respostas prontas (de conversas em paralelo), lembretes, recuperação de Pix, postagens e mailings.
// Espera longa em cadeia: cada resposta do motor dispara a próxima pergunta na hora. Não usa timer, porque o
// Chrome atrasa timers de abas em segundo plano (até 1 vez por minuto) e as mensagens ficavam paradas.
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
(async function pollLoop() {
  for (;;) {
    if (!alive) return;
    if (!ready) { await pause(1000); continue; }
    const r = await bg({ op: 'poll', wait: 1 });
    deliver(r);
    if (r?.error || r?.paused) await pause(3000);
  }
})();
setInterval(() => { if (ready && alive) toPage('hello'); }, 10 * 60 * 1000);
try { chrome.runtime.onMessage.addListener((m) => { if (m?.op === 'rehello' && ready) toPage('hello'); }); } catch (e) {}

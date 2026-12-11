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
});

// Busca respostas prontas (de conversas em paralelo), lembretes, recuperação de Pix, postagens e mailings
let polling = false;
setInterval(async () => {
  if (!ready || polling || !alive) return;
  polling = true; try { deliver(await bg({ op: 'poll' })); } finally { polling = false; }
}, 4000);
setInterval(() => { if (ready && alive) toPage('hello'); }, 10 * 60 * 1000);
try { chrome.runtime.onMessage.addListener((m) => { if (m?.op === 'rehello' && ready) toPage('hello'); }); } catch (e) {}

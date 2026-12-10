// Ponte entre a página do WhatsApp Web e o serviço da extensão.
const TAG = '__colab_auto';
const toPage = (type, data) => window.postMessage({ [TAG]: 1, dir: 'toPage', type, data }, '*');
const bg = (msg) => new Promise((res) => { try { chrome.runtime.sendMessage(msg, (r) => res(r || {})); } catch (e) { res({ error: e.message }); } });
let ready = false, busy = false;

async function deliver(r) { if (r?.out?.length) { busy = true; toPage('send', r.out); } }

window.addEventListener('message', async (ev) => {
  const d = ev.data;
  if (ev.source !== window || !d || !d[TAG] || d.dir !== 'toExt') return;
  if (d.type === 'ready') ready = true;
  if (d.type === 'hello') bg({ op: 'hello', ...d.data });
  if (d.type === 'msg') deliver(await bg({ op: 'msg', ...d.data }));
  if (d.type === 'mine') bg({ op: 'mine', ...d.data });
  if (d.type === 'acks') { busy = false; bg({ op: 'ack', results: d.data }); }
  if (d.type === 'log') console.log('[Colaborador Automático]', d.data);
});

// Busca mensagens agendadas (lembretes, recuperação de Pix, postagens, mailings) a cada 6 s
setInterval(async () => { if (ready && !busy) deliver(await bg({ op: 'poll' })); }, 6000);
// Reenvia número e grupos de tempos em tempos (e quando o código for salvo)
setInterval(() => { if (ready) toPage('hello'); }, 10 * 60 * 1000);
chrome.runtime.onMessage.addListener((m) => { if (m?.op === 'rehello' && ready) toPage('hello'); });

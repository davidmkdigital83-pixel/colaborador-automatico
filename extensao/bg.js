// Serviço da extensão: conversa com o motor do Colaborador Automático.
const FN = 'https://ovpajpdifewkyiwzdyct.supabase.co/functions/v1/motor/waext';

async function cfg() { return chrome.storage.local.get({ token: '', keyword: '', enabled: true, onlyNew: true }); }
function b64(buf) { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000)); return btoa(s); }

async function withMedia(out) {
  for (const it of out || []) {
    for (const m of it.payload?.media || []) {
      try { const r = await fetch(m.url); const ct = r.headers.get('content-type') || 'application/octet-stream'; m.dataUrl = `data:${ct};base64,` + b64(await r.arrayBuffer()); }
      catch (e) { console.warn('mídia', m.url, e); }
    }
  }
  return out;
}

async function post(body, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.status >= 500 && i < tries - 1) { last = j; await new Promise((z) => setTimeout(z, 1500 * (i + 1))); continue; }
      return { r, j };
    } catch (e) { last = e; await new Promise((z) => setTimeout(z, 1500 * (i + 1))); }
  }
  throw last instanceof Error ? last : new Error('motor sem resposta');
}

async function call(body) {
  const c = await cfg();
  if (!c.token) return { error: 'sem código' };
  if (!c.enabled && body.op !== 'hello' && body.op !== 'ack' && body.op !== 'mack') return { paused: true };
  try {
    const { r, j } = await post({ ...body, token: c.token, keyword: c.keyword, onlyNew: c.onlyNew });
    const extra = body.op === 'hello' && r.ok ? { number: String(body.me?.id || '').replace(/@.*/, '') } : {};
    const prev = (await chrome.storage.local.get({ last: {} })).last || {};
    await chrome.storage.local.set({ last: { ...prev, ...extra, at: Date.now(), ok: r.ok, error: j.error || null, op: body.op } });
    if (j.out) j.out = await withMedia(j.out);
    return j;
  } catch (e) {
    await chrome.storage.local.set({ last: { at: Date.now(), ok: false, error: e.message, op: body.op } });
    return { error: e.message };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.op === 'sleep') { setTimeout(() => reply({ ok: true }), Math.max(0, Math.min(Number(msg.ms) || 0, 30000))); return true; }
  call(msg).then(reply); return true;
});

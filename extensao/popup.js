const $ = (id) => document.getElementById(id);
async function load() {
  const c = await chrome.storage.local.get({ token: '', keyword: '', enabled: true, onlyNew: true, last: null });
  $('token').value = c.token; $('keyword').value = c.keyword; $('enabled').checked = c.enabled; $('onlyNew').checked = c.onlyNew;
  const l = c.last, st = $('st');
  if (!c.token) { st.innerHTML = 'Cole o código gerado em <b>Minhas Contas → WhatsApp direto</b>.'; return; }
  if (!l) { st.textContent = 'Abra web.whatsapp.com e aguarde alguns segundos…'; return; }
  const ago = Math.round((Date.now() - l.at) / 1000);
  st.innerHTML = l.ok ? `<span class="ok">● Conectado${l.number ? ' · +' + l.number : ''}</span><br><span class="muted">Último contato com o motor há ${ago}s</span>` : `<span class="bad">● ${l.error || 'Erro'}</span>`;
}
$('save').onclick = async () => {
  await chrome.storage.local.set({ token: $('token').value.trim(), keyword: $('keyword').value.trim(), enabled: $('enabled').checked, onlyNew: $('onlyNew').checked });
  const tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
  for (const t of tabs) chrome.tabs.sendMessage(t.id, { op: 'rehello' }).catch(() => {});
  $('st').textContent = tabs.length ? 'Salvo! Conectando…' : 'Salvo! Agora abra web.whatsapp.com.';
  setTimeout(load, 2500);
};
load();

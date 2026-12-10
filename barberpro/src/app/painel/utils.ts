/** Utilitários compartilhados das páginas do painel (src/app/painel). */

export const brl = (v: number) =>
  v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const initials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');

export const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export const todayISO = () => {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
};

/** 'YYYY-MM-DD' -> 'dd/mm/aaaa' sem problema de fuso horário. */
export const fmtDate = (iso: string) => {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR');
};

/** 'YYYY-MM-DD' -> 'dd/mm'. */
export const fmtDayMonth = (iso: string) => {
  if (!iso) return '—';
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
};

export const addDaysISO = (iso: string, days: number) => {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${dt.getFullYear()}-${mm}-${dd}`;
};

export const diffDays = (fromISO: string, toISO: string) => {
  const [y1, m1, d1] = fromISO.split('-').map(Number);
  const [y2, m2, d2] = toISO.split('-').map(Number);
  const a = new Date(y1, m1 - 1, d1).getTime();
  const b = new Date(y2, m2 - 1, d2).getTime();
  return Math.round((b - a) / 86400000);
};

/** Normaliza telefone para link wa.me (Brasil). */
export const waLink = (phone: string, text: string) => {
  const digits = phone.replace(/\D/g, '');
  const withCountry = digits.length <= 11 ? `55${digits}` : digits;
  return `https://wa.me/${withCountry}?text=${encodeURIComponent(text)}`;
};

export const inputCls =
  'w-full rounded-lg border border-white/10 bg-[#0f0f14] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-[#2f9bff]';

export const labelCls = 'mb-1 block text-xs font-medium text-zinc-400';

export const btnPrimary =
  'inline-flex items-center gap-2 rounded-lg bg-[#2f9bff] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1f8aee] disabled:opacity-50';

export const btnGhost =
  'inline-flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-zinc-200 hover:bg-white/10';

export const btnDanger =
  'inline-flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300 hover:bg-red-500/20';

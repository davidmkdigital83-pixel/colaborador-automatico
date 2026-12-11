// Configurações da barbearia (tela Configurações → página pública e agendamento).

export type DayHours = { day: string; open: string; close: string; closed: boolean };

export interface EstablishmentSettings {
  info: { name: string; phone: string; email: string; instagram: string; address: string };
  hours: DayHours[];
  payments: string[];
  description: string;
}

export const WEEK_DAYS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];

export const DEFAULT_SETTINGS: EstablishmentSettings = {
  info: { name: '', phone: '', email: '', instagram: '', address: '' },
  hours: WEEK_DAYS.map((day) => ({ day, open: '08:00', close: '19:00', closed: day === 'Domingo' })),
  payments: ['Pix', 'Cartão de crédito', 'Cartão de débito', 'Dinheiro'],
  description: '',
};

/** Nome do dia (Segunda…Domingo) de uma data 'YYYY-MM-DD'. */
export function weekDayName(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay(); // 0 = domingo
  return WEEK_DAYS[(dow + 6) % 7];
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const toHHMM = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/**
 * Horários livres de um profissional num dia.
 * - respeita o horário de funcionamento (configurações) e o expediente do profissional;
 * - não sobrepõe atendimentos já marcados (pela duração de cada serviço);
 * - no dia de hoje, só horários futuros.
 */
export function freeSlots(opts: {
  date: string;
  durationMin: number;
  hours: DayHours[];
  pro?: { workDays?: string[]; workStart?: string; workEnd?: string };
  busy: { time: string; durationMin: number }[];
  stepMin?: number;
  now?: Date;
}): string[] {
  const dayName = weekDayName(opts.date);
  const day = opts.hours.find((h) => h.day === dayName);
  if (!day || day.closed) return [];
  if (opts.pro?.workDays?.length && !opts.pro.workDays.includes(dayName)) return [];
  const start = Math.max(toMin(day.open), toMin(opts.pro?.workStart ?? day.open));
  const end = Math.min(toMin(day.close), toMin(opts.pro?.workEnd ?? day.close));
  const step = opts.stepMin ?? 30;
  const dur = Math.max(5, opts.durationMin || 30);
  const busy = opts.busy.map((b) => [toMin(b.time), toMin(b.time) + Math.max(5, b.durationMin || 30)]);
  const now = opts.now ?? new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const nowMin = opts.date === todayIso ? now.getHours() * 60 + now.getMinutes() : -1;
  const out: string[] = [];
  for (let t = start; t + dur <= end; t += step) {
    if (t <= nowMin) continue;
    if (busy.some(([b0, b1]) => t < b1 && t + dur > b0)) continue;
    out.push(toHHMM(t));
  }
  return out;
}

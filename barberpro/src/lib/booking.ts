// Regras de horário compartilhadas entre o agendamento online (servidor)
// e o modo demo (navegador).
import { freeSlots, type DayHours } from './settings';
import type { Appointment, Service } from './types';

export function slotsFor(opts: {
  date: string;
  service: Pick<Service, 'id' | 'durationMin'>;
  professional: { id: string; workDays?: string[]; workStart?: string; workEnd?: string };
  appointments: Appointment[];
  services: Pick<Service, 'id' | 'durationMin'>[];
  hours: DayHours[];
}): string[] {
  const durationOf = (serviceId: string) =>
    opts.services.find((s) => s.id === serviceId)?.durationMin ?? 30;
  const busy = opts.appointments
    .filter(
      (a) =>
        a.professionalId === opts.professional.id &&
        a.date === opts.date &&
        a.status !== 'cancelado',
    )
    .map((a) => ({ time: a.time, durationMin: durationOf(a.serviceId) }));
  return freeSlots({
    date: opts.date,
    durationMin: opts.service.durationMin,
    hours: opts.hours,
    pro: opts.professional,
    busy,
  });
}

export const isISODate = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
export const isHHMM = (v: unknown): v is string =>
  typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

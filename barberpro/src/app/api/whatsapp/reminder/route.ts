// POST /api/whatsapp/reminder — envia lembrete de agendamento por WhatsApp.
// Body aceito (JSON):
//   { "appointmentId": "<id>" }               → resolve pelos dados da barbearia do dono logado
//   { "appointment": { clientName, clientPhone, serviceName, professionalName, date, time } }
// Se o WhatsApp não estiver configurado, responde 503 com { sent: false, reason: 'not_configured' }
// e o link wa.me de fallback — sem expor segredos.
import { NextResponse } from 'next/server';
import {
  getWhatsAppLink,
  isWhatsAppConfigured,
  buildAppointmentReminderText,
  sendAppointmentReminder,
  type AppointmentMessageInput,
} from '@/lib/whatsapp';
import { errorResponse, getSettings, loadCollection, requireOwner } from '@/lib/public-server';
import type { Appointment, Client, Professional, Service } from '@/lib/types';

export const runtime = 'nodejs';

function isValidDate(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(Date.parse(`${iso}T00:00:00`));
}

function isValidTime(hhmm: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm);
}

function parseAppointmentInput(body: unknown): AppointmentMessageInput | null {
  if (typeof body !== 'object' || body === null) return null;
  const b = body as Record<string, unknown>;
  const raw = b.appointment;
  if (typeof raw !== 'object' || raw === null) return null;
  const a = raw as Record<string, unknown>;
  const input: AppointmentMessageInput = {
    clientName: typeof a.clientName === 'string' ? a.clientName.trim() : '',
    clientPhone: typeof a.clientPhone === 'string' ? a.clientPhone.trim() : '',
    serviceName: typeof a.serviceName === 'string' ? a.serviceName.trim() : '',
    professionalName: typeof a.professionalName === 'string' ? a.professionalName.trim() : '',
    date: typeof a.date === 'string' ? a.date.trim() : '',
    time: typeof a.time === 'string' ? a.time.trim() : '',
    establishmentName:
      typeof a.establishmentName === 'string' ? a.establishmentName.trim() : undefined,
  };
  if (
    !input.clientName ||
    !input.clientPhone ||
    !input.serviceName ||
    !input.professionalName ||
    !isValidDate(input.date) ||
    !isValidTime(input.time)
  ) {
    return null;
  }
  return input;
}

async function resolveByAppointmentId(
  estId: string,
  appointmentId: string,
): Promise<AppointmentMessageInput | null> {
  const [appointments, clients, services, professionals, settings] = await Promise.all([
    loadCollection<Appointment>(estId, 'appointments'),
    loadCollection<Client>(estId, 'clients'),
    loadCollection<Service>(estId, 'services'),
    loadCollection<Professional>(estId, 'professionals'),
    getSettings(estId),
  ]);
  const appointment = appointments.find((a) => a.id === appointmentId);
  if (!appointment) return null;
  const client = clients.find((c) => c.id === appointment.clientId);
  const service = services.find((s) => s.id === appointment.serviceId);
  const professional = professionals.find((p) => p.id === appointment.professionalId);
  if (!client?.phone || !service || !professional) return null;
  return {
    clientName: client.name,
    clientPhone: client.phone,
    serviceName: service.name,
    professionalName: professional.name,
    date: appointment.date,
    time: appointment.time,
    establishmentName: settings.info.name || undefined,
  };
}

export async function POST(req: Request) {
  // Só o dono logado envia (com Supabase); o id do agendamento é sempre
  // procurado na barbearia dele.
  let estId: string | null;
  try {
    estId = await requireOwner(req);
  } catch (err) {
    return errorResponse(err);
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Body inválido: esperado JSON.' }, { status: 400 });
  }

  let input: AppointmentMessageInput | null = null;
  if (typeof body === 'object' && body !== null) {
    const b = body as Record<string, unknown>;
    if (estId && typeof b.appointmentId === 'string' && b.appointmentId.trim()) {
      input = await resolveByAppointmentId(estId, b.appointmentId.trim());
      if (!input) {
        return NextResponse.json(
          { ok: false, error: 'Agendamento não encontrado.' },
          { status: 404 },
        );
      }
    } else {
      input = parseAppointmentInput(body);
    }
  }
  if (!input) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Dados inválidos. Envie appointmentId ou appointment com clientName, clientPhone, serviceName, professionalName, date (YYYY-MM-DD) e time (HH:mm).',
      },
      { status: 400 },
    );
  }

  if (!isWhatsAppConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        sent: false,
        reason: 'not_configured',
        error: 'WhatsApp não configurado. Configure as variáveis WHATSAPP_* no .env.',
        fallbackLink: getWhatsAppLink(input.clientPhone, buildAppointmentReminderText(input)),
      },
      { status: 503 },
    );
  }

  const result = await sendAppointmentReminder(input);
  if (!result.sent) {
    return NextResponse.json(
      { ok: false, sent: false, reason: result.reason, error: result.error ?? 'Falha ao enviar.' },
      { status: 502 },
    );
  }
  return NextResponse.json({ ok: true, sent: true, provider: result.provider, messageId: result.messageId });
}

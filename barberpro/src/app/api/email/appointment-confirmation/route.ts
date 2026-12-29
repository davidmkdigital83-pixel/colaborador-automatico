// POST /api/email/appointment-confirmation — envia e-mail de confirmação de agendamento.
// Body (JSON): { to, clientName, serviceName, professionalName, date (YYYY-MM-DD), time (HH:mm) }
// Se o e-mail não estiver configurado, responde 503 com { sent: false, reason: 'not_configured' }.
// Não expõe segredos. Confirmação de cadastro e recuperação de senha são do Supabase Auth.
import { NextResponse } from 'next/server';
import { isEmailConfigured, sendAppointmentConfirmationEmail } from '@/lib/email';
import { errorResponse, requireOwner } from '@/lib/public-server';

export const runtime = 'nodejs';

function isValidDate(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(Date.parse(`${iso}T00:00:00`));
}

function isValidTime(hhmm: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export async function POST(req: Request) {
  // Só o dono logado dispara e-mails (evita uso da rota como relay de spam).
  try {
    await requireOwner(req);
  } catch (err) {
    return errorResponse(err);
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Body inválido: esperado JSON.' }, { status: 400 });
  }
  if (typeof body !== 'object' || body === null) {
    return NextResponse.json({ ok: false, error: 'Body inválido: esperado JSON.' }, { status: 400 });
  }

  const b = body as Record<string, unknown>;
  const input = {
    to: typeof b.to === 'string' ? b.to.trim() : '',
    clientName: typeof b.clientName === 'string' ? b.clientName.trim() : '',
    serviceName: typeof b.serviceName === 'string' ? b.serviceName.trim() : '',
    professionalName: typeof b.professionalName === 'string' ? b.professionalName.trim() : '',
    date: typeof b.date === 'string' ? b.date.trim() : '',
    time: typeof b.time === 'string' ? b.time.trim() : '',
    establishmentName:
      typeof b.establishmentName === 'string' ? b.establishmentName.trim() : undefined,
  };

  if (!isValidEmail(input.to)) {
    return NextResponse.json({ ok: false, error: 'Campo "to" deve ser um e-mail válido.' }, { status: 400 });
  }
  if (!input.clientName || !input.serviceName || !input.professionalName) {
    return NextResponse.json(
      { ok: false, error: 'Campos obrigatórios: to, clientName, serviceName, professionalName, date, time.' },
      { status: 400 },
    );
  }
  if (!isValidDate(input.date) || !isValidTime(input.time)) {
    return NextResponse.json(
      { ok: false, error: 'Use date no formato YYYY-MM-DD e time no formato HH:mm.' },
      { status: 400 },
    );
  }

  if (!isEmailConfigured()) {
    return NextResponse.json(
      {
        ok: false,
        sent: false,
        reason: 'not_configured',
        error: 'E-mail não configurado. Configure as variáveis EMAIL_* / RESEND_* ou SMTP_* no .env.',
      },
      { status: 503 },
    );
  }

  const result = await sendAppointmentConfirmationEmail(input);
  if (!result.sent) {
    return NextResponse.json(
      { ok: false, sent: false, reason: result.reason, error: result.error ?? 'Falha ao enviar.' },
      { status: 502 },
    );
  }
  return NextResponse.json({ ok: true, sent: true, provider: result.provider, messageId: result.messageId });
}

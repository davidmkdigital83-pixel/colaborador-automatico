// POST /api/public/book — cliente logado marca um horário.
// Body: { slug, serviceId, professionalId, date: 'YYYY-MM-DD', time: 'HH:mm', phone? }
// Header: Authorization: Bearer <access token do Supabase>
import { randomUUID } from 'node:crypto';
import { isHHMM, isISODate, slotsFor } from '@/lib/booking';
import { sendAppointmentConfirmationEmail } from '@/lib/email';
import {
  PublicError,
  admin,
  errorResponse,
  findEstablishment,
  getSettings,
  loadCollection,
  upsertRecord,
  userFromRequest,
} from '@/lib/public-server';
import type { Appointment, Client, Professional, Service } from '@/lib/types';
import { sendAppointmentConfirmation } from '@/lib/whatsapp';

export const runtime = 'nodejs';

interface Body {
  slug?: string;
  serviceId?: string;
  professionalId?: string;
  date?: string;
  time?: string;
  phone?: string;
}

export async function POST(req: Request) {
  try {
    const user = await userFromRequest(req);
    const body = (await req.json().catch(() => ({}))) as Body;
    const { slug, serviceId, professionalId, date, time } = body;
    if (!slug || !serviceId || !professionalId || !isISODate(date) || !isHHMM(time)) {
      throw new PublicError(400, 'Escolha serviço, profissional, dia e horário.');
    }

    const est = await findEstablishment(slug);
    const [settings, services, professionals, appointments, clients] = await Promise.all([
      getSettings(est.id),
      loadCollection<Service>(est.id, 'services'),
      loadCollection<Professional>(est.id, 'professionals'),
      loadCollection<Appointment>(est.id, 'appointments'),
      loadCollection<Client & { authUserId?: string }>(est.id, 'clients'),
    ]);
    const service = services.find((s) => s.id === serviceId);
    const professional = professionals.find((p) => p.id === professionalId);
    if (!service || !professional) throw new PublicError(404, 'Serviço ou profissional não encontrado.');
    if (professional.serviceIds.length && !professional.serviceIds.includes(service.id)) {
      throw new PublicError(400, `${professional.name} não faz ${service.name}.`);
    }
    const free = slotsFor({ date, service, professional, appointments, services, hours: settings.hours });
    if (!free.includes(time)) {
      throw new PublicError(409, 'Esse horário acabou de ser ocupado ou está fora do expediente. Escolha outro.');
    }

    // Cliente: o mesmo cadastro do painel (pelo login ou pelo e-mail).
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const email = (user.email ?? '').toLowerCase();
    const confirmedEmail = user.email_confirmed_at ? email : '';
    let client = clients.find(
      (c) =>
        c.authUserId === user.id ||
        (confirmedEmail && !c.authUserId && (c.email ?? '').toLowerCase() === confirmedEmail),
    );
    const phone = String(body.phone || meta.phone || client?.phone || '').slice(0, 30);
    if (!client) {
      client = {
        id: randomUUID(),
        name: String(meta.full_name || email.split('@')[0] || 'Cliente').slice(0, 120),
        phone,
        email,
        birthDate: '',
        notes: 'Cadastrado pelo agendamento online.',
        address: '',
        authUserId: user.id,
      };
      await upsertRecord(est.id, 'clients', client);
    } else if (!client.authUserId || (!client.phone && phone)) {
      client = { ...client, authUserId: user.id, phone: client.phone || phone };
      await upsertRecord(est.id, 'clients', client);
    }

    const appointment: Appointment = {
      id: randomUUID(),
      clientId: client.id,
      serviceId: service.id,
      professionalId: professional.id,
      date,
      time,
      status: 'agendado',
      price: service.price,
      source: 'online',
      createdAt: new Date().toISOString(),
    };
    await upsertRecord(est.id, 'appointments', appointment);

    // Conferência de corrida: dois clientes no mesmo horário ao mesmo tempo.
    const after = await loadCollection<Appointment>(est.id, 'appointments');
    const rival = after.find(
      (a) =>
        a.id !== appointment.id &&
        a.professionalId === professional.id &&
        a.date === date &&
        a.time === time &&
        a.status !== 'cancelado' &&
        (a.createdAt ?? '') <= (appointment.createdAt ?? ''),
    );
    if (rival) {
      await admin()
        .from('records')
        .delete()
        .eq('establishment_id', est.id)
        .eq('collection', 'appointments')
        .eq('id', appointment.id);
      throw new PublicError(409, 'Esse horário acabou de ser ocupado. Escolha outro.');
    }

    const shopName = settings.info.name || est.name;
    const notify = { sentWhatsApp: false, sentEmail: false };
    const [wa, mail] = await Promise.allSettled([
      client.phone
        ? sendAppointmentConfirmation({
            clientName: client.name,
            clientPhone: client.phone,
            serviceName: service.name,
            professionalName: professional.name,
            date,
            time,
            establishmentName: shopName,
          })
        : Promise.resolve({ sent: false }),
      email
        ? sendAppointmentConfirmationEmail({
            to: email,
            clientName: client.name,
            serviceName: service.name,
            professionalName: professional.name,
            date,
            time,
            establishmentName: shopName,
          })
        : Promise.resolve({ sent: false }),
    ]);
    notify.sentWhatsApp = wa.status === 'fulfilled' && Boolean(wa.value.sent);
    notify.sentEmail = mail.status === 'fulfilled' && Boolean(mail.value.sent);

    return Response.json({ appointment, ...notify });
  } catch (err) {
    return errorResponse(err);
  }
}

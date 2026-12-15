// GET  /api/public/me — agendamentos do cliente logado em todas as barbearias.
// POST /api/public/me — { action: 'cancel', establishmentId, appointmentId }
//                       { action: 'review', establishmentId, appointmentId, rating, comment }
import { randomUUID } from 'node:crypto';
import {
  PublicError,
  admin,
  errorResponse,
  getSettings,
  loadCollection,
  upsertRecord,
  userFromRequest,
} from '@/lib/public-server';
import type { Appointment, Client, Professional, Review, Service } from '@/lib/types';
import type { User } from '@supabase/supabase-js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ClientRow = { establishment_id: string; id: string; data: Client & { authUserId?: string } };

async function myClientRows(user: User): Promise<ClientRow[]> {
  // Só casa pelo e-mail se ele foi confirmado (senão alguém poderia se
  // cadastrar com o e-mail de outro cliente e ver os horários dele).
  const email = user.email_confirmed_at ? (user.email ?? '').toLowerCase() : '';
  const byAuth = admin()
    .from('records')
    .select('establishment_id, id, data')
    .eq('collection', 'clients')
    .eq('data->>authUserId', user.id);
  const byEmail = email
    ? admin()
        .from('records')
        .select('establishment_id, id, data')
        .eq('collection', 'clients')
        .ilike('data->>email', email.replace(/[\\%_]/g, (c) => `\\${c}`))
    : null;
  const [a, b] = await Promise.all([byAuth, byEmail ?? Promise.resolve({ data: [], error: null })]);
  if (a.error) throw new PublicError(500, a.error.message);
  if (b.error) throw new PublicError(500, b.error.message);
  const seen = new Set<string>();
  return [...(a.data ?? []), ...(b.data ?? [])].filter((r) => {
    const k = `${r.establishment_id}:${r.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }) as ClientRow[];
}

export async function GET(req: Request) {
  try {
    const user = await userFromRequest(req);
    const rows = await myClientRows(user);
    const estIds = Array.from(new Set(rows.map((r) => r.establishment_id)));
    const out = [];
    for (const estId of estIds) {
      const clientIds = new Set(rows.filter((r) => r.establishment_id === estId).map((r) => r.id));
      const [{ data: est }, settings, appointments, services, professionals, reviews] = await Promise.all([
        admin().from('establishments').select('name, slug').eq('id', estId).maybeSingle(),
        getSettings(estId),
        loadCollection<Appointment>(estId, 'appointments'),
        loadCollection<Service>(estId, 'services'),
        loadCollection<Professional>(estId, 'professionals'),
        loadCollection<Review & { appointmentId?: string }>(estId, 'reviews'),
      ]);
      for (const a of appointments.filter((x) => clientIds.has(x.clientId))) {
        out.push({
          ...a,
          establishmentId: estId,
          establishmentName: settings.info.name || est?.name || 'Barbearia',
          establishmentSlug: est?.slug ?? '',
          serviceName: services.find((s) => s.id === a.serviceId)?.name ?? 'Serviço',
          professionalName: professionals.find((p) => p.id === a.professionalId)?.name ?? '—',
          reviewed: reviews.some((r) => r.appointmentId === a.id),
        });
      }
    }
    out.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    return Response.json({
      name: String(meta.full_name || (user.email ?? '').split('@')[0]),
      email: user.email,
      appointments: out,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

interface PostBody {
  action?: 'cancel' | 'review';
  establishmentId?: string;
  appointmentId?: string;
  rating?: number;
  comment?: string;
}

export async function POST(req: Request) {
  try {
    const user = await userFromRequest(req);
    const body = (await req.json().catch(() => ({}))) as PostBody;
    if (!body.establishmentId || !body.appointmentId) throw new PublicError(400, 'Agendamento inválido.');
    const rows = (await myClientRows(user)).filter((r) => r.establishment_id === body.establishmentId);
    if (!rows.length) throw new PublicError(404, 'Agendamento não encontrado.');
    const clientIds = new Set(rows.map((r) => r.id));
    const appointments = await loadCollection<Appointment>(body.establishmentId, 'appointments');
    const appt = appointments.find((a) => a.id === body.appointmentId && clientIds.has(a.clientId));
    if (!appt) throw new PublicError(404, 'Agendamento não encontrado.');

    if (body.action === 'cancel') {
      if (appt.status !== 'agendado') throw new PublicError(400, 'Só dá para cancelar horários ainda marcados.');
      await upsertRecord(body.establishmentId, 'appointments', { ...appt, status: 'cancelado' });
      return Response.json({ ok: true });
    }

    if (body.action === 'review') {
      const rating = Math.round(Number(body.rating));
      if (appt.status !== 'concluido') throw new PublicError(400, 'Avalie depois do atendimento.');
      if (!(rating >= 1 && rating <= 5)) throw new PublicError(400, 'Dê de 1 a 5 estrelas.');
      const reviews = await loadCollection<Review & { appointmentId?: string }>(body.establishmentId, 'reviews');
      if (reviews.some((r) => r.appointmentId === appt.id)) throw new PublicError(409, 'Você já avaliou este atendimento.');
      const client = rows.find((r) => r.id === appt.clientId)!.data;
      const today = new Date().toISOString().slice(0, 10);
      await upsertRecord(body.establishmentId, 'reviews', {
        id: randomUUID(),
        clientId: appt.clientId,
        clientName: client.name,
        professionalId: appt.professionalId,
        serviceId: appt.serviceId,
        appointmentId: appt.id,
        rating,
        comment: String(body.comment ?? '').slice(0, 1000),
        date: today,
      });
      return Response.json({ ok: true });
    }

    throw new PublicError(400, 'Ação inválida.');
  } catch (err) {
    return errorResponse(err);
  }
}

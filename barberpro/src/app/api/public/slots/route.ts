// GET /api/public/slots?slug=&date=&serviceId=&professionalId= — horários livres.
import { slotsFor, isISODate } from '@/lib/booking';
import {
  errorResponse,
  findEstablishment,
  getSettings,
  loadCollection,
} from '@/lib/public-server';
import type { Appointment, Professional, Service } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    const slug = p.get('slug') ?? '';
    const date = p.get('date');
    const serviceId = p.get('serviceId') ?? '';
    const professionalId = p.get('professionalId') ?? '';
    if (!slug || !isISODate(date) || !serviceId || !professionalId) {
      return Response.json({ error: 'Parâmetros inválidos.' }, { status: 400 });
    }
    const est = await findEstablishment(slug);
    const [settings, services, professionals, appointments] = await Promise.all([
      getSettings(est.id),
      loadCollection<Service>(est.id, 'services'),
      loadCollection<Professional>(est.id, 'professionals'),
      loadCollection<Appointment>(est.id, 'appointments'),
    ]);
    const service = services.find((s) => s.id === serviceId);
    const professional = professionals.find((x) => x.id === professionalId);
    if (!service || !professional) {
      return Response.json({ error: 'Serviço ou profissional não encontrado.' }, { status: 404 });
    }
    return Response.json({
      slots: slotsFor({ date, service, professional, appointments, services, hours: settings.hours }),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

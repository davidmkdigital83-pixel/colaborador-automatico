// POST /api/payments/checkout — cria um checkout de plano ou de agendamento.
// GET  /api/payments/checkout — devolve o status da configuração (sem segredos).
import { NextResponse } from 'next/server';
import {
  PaymentsNotConfiguredError,
  PaymentProviderError,
  createAppointmentPayment,
  createPlanCheckout,
  getPaymentProvider,
  getPlanById,
  isPaymentsConfigured,
} from '@/lib/payments';
import { PublicError, loadCollection, requireOwner } from '@/lib/public-server';
import type { Appointment } from '@/lib/types';

export const runtime = 'nodejs';

export async function GET() {
  return NextResponse.json({
    configured: isPaymentsConfigured(),
    provider: getPaymentProvider(),
  });
}

interface CheckoutBody {
  type?: 'plan' | 'appointment';
  planId?: string;
  establishmentId?: string;
  payerEmail?: string;
  appointmentId?: string;
  amount?: number;
  description?: string;
  clientEmail?: string;
}

export async function POST(req: Request) {
  let body: CheckoutBody;
  try {
    body = (await req.json()) as CheckoutBody;
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido (JSON esperado).' }, { status: 400 });
  }

  try {
    // Com Supabase, só o dono logado cria checkout, sempre para a própria barbearia.
    const ownerEst = await requireOwner(req);
    if (body.type === 'plan') {
      const plan = body.planId ? getPlanById(body.planId) : undefined;
      if (!plan) {
        return NextResponse.json({ error: 'Plano inválido.' }, { status: 400 });
      }
      if (plan.priceBRL <= 0) {
        return NextResponse.json({
          free: true,
          message: `O plano ${plan.name} é gratuito — nenhum pagamento é necessário.`,
        });
      }
      const result = await createPlanCheckout(
        plan,
        ownerEst ?? body.establishmentId ?? 'demo',
        body.payerEmail,
      );
      return NextResponse.json(result);
    }

    if (body.type === 'appointment') {
      let amount = body.amount;
      let description = body.description;
      let clientEmail = body.clientEmail;

      if (body.appointmentId) {
        if (!ownerEst) {
          return NextResponse.json({ error: 'Pagamento por agendamento exige o Supabase configurado.' }, { status: 503 });
        }
        const apt = (await loadCollection<Appointment>(ownerEst, 'appointments')).find(
          (a) => a.id === body.appointmentId,
        );
        if (!apt) {
          return NextResponse.json({ error: 'Agendamento não encontrado.' }, { status: 404 });
        }
        amount = apt.price;
        description = description ?? `Agendamento ${apt.id} — ${apt.date} ${apt.time}`;
      }
      if (!amount || amount <= 0 || !description) {
        return NextResponse.json(
          { error: 'Informe appointmentId ou amount + description do agendamento.' },
          { status: 400 },
        );
      }
      const result = await createAppointmentPayment(
        {
          id: body.appointmentId ?? `avulso-${Date.now().toString(36)}`,
          description,
          clientEmail,
          establishmentId: ownerEst ?? undefined,
        },
        amount,
      );
      return NextResponse.json(result);
    }

    return NextResponse.json(
      { error: 'Informe type: "plan" ou "appointment".' },
      { status: 400 },
    );
  } catch (err) {
    if (err instanceof PublicError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof PaymentsNotConfiguredError) {
      return NextResponse.json(
        {
          error: 'Pagamento online não configurado.',
          detail:
            'Configure as variáveis de ambiente do provedor (Mercado Pago ou Asaas) no .env.local — veja .env.example.',
        },
        { status: 503 },
      );
    }
    if (err instanceof PaymentProviderError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    console.error('[payments/checkout] erro inesperado:', err);
    return NextResponse.json({ error: 'Erro interno ao criar o checkout.' }, { status: 500 });
  }
}

// POST /api/payments/webhook — recebe notificações do provedor (Mercado Pago / Asaas).
// - Valida a assinatura quando o segredo de webhook está configurado (401 se inválida).
// - Mercado Pago: o webhook só avisa; status, valor e referência vêm da API.
// - Com Supabase (service role), registra a transação em `payment_transactions`
//   e aplica o efeito: plano aprovado → `establishments.plan`; agendamento
//   pago → marca `paid` no agendamento e lança a receita no financeiro.
// - Sem Supabase: apenas registra no log.
// - Nunca expõe segredos nem detalhes internos na resposta.
import { NextResponse } from 'next/server';
import {
  getMercadoPagoPayment,
  getPaymentProvider,
  getPlanById,
  getWebhookSecret,
  isPaymentsConfigured,
  normalizeWebhookEvent,
  verifyWebhookSignature,
  type PaymentStatus,
} from '@/lib/payments';
import { getSupabaseAdmin } from '@/lib/supabase-admin';
import type { Appointment, FinancialTx } from '@/lib/types';

export const runtime = 'nodejs';

const UUID = /^[0-9a-f-]{36}$/i;

/** plan:<planId>:est:<estId> | appointment:<aptId>[:est:<estId>] */
function parseReference(ref?: string) {
  if (!ref) return null;
  const plan = /^plan:([^:]+):est:([^:]+)$/.exec(ref);
  if (plan) return { type: 'plan' as const, planId: plan[1], estId: plan[2] };
  const apt = /^appointment:([^:]+)(?::est:([^:]+))?$/.exec(ref);
  if (apt) return { type: 'appointment' as const, appointmentId: apt[1], estId: apt[2] };
  return null;
}

export async function POST(req: Request) {
  const provider = getPaymentProvider();
  const rawBody = await req.text();

  const secret = getWebhookSecret();
  const signature =
    provider === 'asaas' ? req.headers.get('asaas-access-token') : req.headers.get('x-signature');

  if (!secret) {
    console.warn(`[payments/webhook] segredo de webhook não configurado (${provider}) — assinatura não verificada.`);
  } else if (
    !verifyWebhookSignature(rawBody, signature, secret, {
      requestId: req.headers.get('x-request-id') ?? undefined,
    })
  ) {
    console.warn(`[payments/webhook] assinatura inválida (${provider}) — evento descartado.`);
    return NextResponse.json({ received: false }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody) as unknown;
  } catch {
    return NextResponse.json({ received: false, error: 'JSON inválido.' }, { status: 400 });
  }

  const event = normalizeWebhookEvent(provider, payload);
  if (!event) return NextResponse.json({ received: true });

  let status: PaymentStatus = event.status;
  let externalReference = event.externalReference;
  let amount = event.amount;
  let payerEmail: string | undefined;
  if (provider === 'mercadopago') {
    if (!isPaymentsConfigured()) return NextResponse.json({ received: true });
    try {
      const p = await getMercadoPagoPayment(event.paymentId);
      ({ status, externalReference, amount, payerEmail } = p);
    } catch (err) {
      console.error('[payments/webhook] falha ao consultar o pagamento no Mercado Pago:', err);
      // 500 faz o Mercado Pago reenviar a notificação depois.
      return NextResponse.json({ received: false }, { status: 500 });
    }
  }

  const ref = parseReference(externalReference);
  const admin = getSupabaseAdmin();
  if (!admin || !ref) {
    console.log('[payments/webhook] evento recebido (sem Supabase ou sem referência):', {
      provider,
      paymentId: event.paymentId,
      status,
      externalReference,
    });
    return NextResponse.json({ received: true });
  }

  const estId = ref.estId && UUID.test(ref.estId) ? ref.estId : null;
  const { error } = await admin.from('payment_transactions').upsert(
    {
      establishment_id: estId,
      appointment_id: ref.type === 'appointment' ? ref.appointmentId : null,
      provider,
      provider_payment_id: event.paymentId,
      type: ref.type,
      plan_id: ref.type === 'plan' ? ref.planId : null,
      amount_cents: Math.max(0, Math.round((amount ?? 0) * 100)),
      status,
      payer_email: payerEmail ?? null,
      raw_event: payload as object,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'provider,provider_payment_id' },
  );
  if (error) {
    console.error('[payments/webhook] falha ao gravar a transação:', error.message);
    return NextResponse.json({ received: false }, { status: 500 });
  }

  if (status === 'approved' && estId) {
    if (ref.type === 'plan' && getPlanById(ref.planId)) {
      await admin.from('establishments').update({ plan: ref.planId, updated_at: new Date().toISOString() }).eq('id', estId);
    }
    if (ref.type === 'appointment') {
      const { data: row } = await admin
        .from('records')
        .select('data')
        .eq('establishment_id', estId)
        .eq('collection', 'appointments')
        .eq('id', ref.appointmentId)
        .maybeSingle();
      const apt = row?.data as (Omit<Appointment, 'id'> & { paid?: boolean }) | undefined;
      if (apt && !apt.paid) {
        await admin
          .from('records')
          .update({ data: { ...apt, paid: true, paymentId: event.paymentId } })
          .eq('establishment_id', estId)
          .eq('collection', 'appointments')
          .eq('id', ref.appointmentId);
        const tx: Omit<FinancialTx, 'id'> = {
          description: `Pagamento online — agendamento ${apt.date} ${apt.time}`,
          amount: amount ?? apt.price,
          type: 'receita',
          date: new Date().toISOString().slice(0, 10),
          category: 'Serviços',
          paymentMethod: provider === 'asaas' ? 'Asaas' : 'Mercado Pago',
          status: 'pago',
          professionalId: apt.professionalId,
        };
        await admin
          .from('records')
          .upsert({ establishment_id: estId, collection: 'financial', id: `pay-${event.paymentId}`, data: tx });
      }
    }
  }

  return NextResponse.json({ received: true });
}

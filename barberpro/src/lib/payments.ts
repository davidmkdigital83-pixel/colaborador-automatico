// Camada de pagamento online — BarberPro
// Provedor padrão (BR): Mercado Pago. Alternativa: Asaas.
// Tudo é configurado por variáveis de ambiente; nenhuma chave é hardcoded
// e nenhuma cobrança real é feita sem as credenciais configuradas.
//
// Env (ver .env.example):
//   PAYMENTS_PROVIDER=mercadopago | asaas        (padrão: mercadopago)
//   MERCADOPAGO_ACCESS_TOKEN / MERCADOPAGO_PUBLIC_KEY / MERCADOPAGO_WEBHOOK_SECRET
//   ASAAS_API_KEY / ASAAS_ENV=sandbox|production / ASAAS_WEBHOOK_TOKEN

import { createHmac, timingSafeEqual } from 'node:crypto';

export type PaymentProvider = 'mercadopago' | 'asaas';

export type PaymentStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'refunded'
  | 'unknown';

export interface Plan {
  id: string;
  name: string;
  /** Preço mensal em BRL. 0 = plano gratuito (sem checkout). */
  priceBRL: number;
  description: string;
}

/** Planos da landing (mesmos de src/app/page.tsx). */
export const PLANS: Plan[] = [
  { id: 'solo', name: 'Solo', priceBRL: 0, description: 'Para começar sozinho e testar tudo.' },
  { id: 'equipe', name: 'Equipe', priceBRL: 49, description: 'Para barbearias pequenas com equipe.' },
  { id: 'pro', name: 'Pro', priceBRL: 99, description: 'Para barbearias grandes, sem limite de equipe.' },
];

export function getPlanById(planId: string): Plan | undefined {
  return PLANS.find((p) => p.id === planId);
}

export interface CheckoutResult {
  /** URL do checkout hospedado (Mercado Pago / Asaas). */
  checkoutUrl: string;
  /** Id do pagamento/preferência no provedor. */
  paymentId: string;
  provider: PaymentProvider;
  status: PaymentStatus;
}

export interface AppointmentPaymentInput {
  id: string;
  /** Descrição exibida no checkout (ex.: "Corte Degradê — Marcos Silva"). */
  description: string;
  clientEmail?: string;
  /** Barbearia do agendamento (vai na referência externa para o webhook). */
  establishmentId?: string;
}

export class PaymentsNotConfiguredError extends Error {
  constructor(provider: PaymentProvider) {
    super(
      `Pagamento online não configurado (provedor: ${provider}). ` +
        `Configure as variáveis de ambiente do provedor no .env.local — veja .env.example.`,
    );
    this.name = 'PaymentsNotConfiguredError';
  }
}

export class PaymentProviderError extends Error {
  constructor(
    public readonly provider: PaymentProvider,
    message: string,
    public readonly statusCode?: number,
  ) {
    super(message);
    this.name = 'PaymentProviderError';
  }
}

/** Provedor ativo, lido de PAYMENTS_PROVIDER (padrão: mercadopago). */
export function getPaymentProvider(): PaymentProvider {
  return process.env.PAYMENTS_PROVIDER === 'asaas' ? 'asaas' : 'mercadopago';
}

/** true quando as credenciais do provedor ativo estão presentes. */
export function isPaymentsConfigured(): boolean {
  if (getPaymentProvider() === 'asaas') {
    return Boolean(process.env.ASAAS_API_KEY);
  }
  return Boolean(process.env.MERCADOPAGO_ACCESS_TOKEN);
}

/** URL base pública do app (para retorno/notificação), quando definida. */
function getAppBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '');
}

function asaasBaseUrl(): string {
  return process.env.ASAAS_ENV === 'production'
    ? 'https://api.asaas.com'
    : 'https://sandbox.asaas.com/api';
}

async function providerFetch(
  provider: PaymentProvider,
  url: string,
  init: RequestInit & { authHeader: string },
): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: init.authHeader,
      ...(init.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const detail =
      typeof body.message === 'string'
        ? body.message
        : typeof body.error === 'string'
          ? body.error
          : res.statusText;
    throw new PaymentProviderError(provider, `Falha no provedor (${res.status}): ${detail}`, res.status);
  }
  return body;
}

function mpAuth(): string {
  return `Bearer ${process.env.MERCADOPAGO_ACCESS_TOKEN as string}`;
}

function asaasAuth(): string {
  return `access_token ${process.env.ASAAS_API_KEY as string}`;
}

// ---------------------------------------------------------------------------
// Mercado Pago
// ---------------------------------------------------------------------------

async function mpCreatePreference(input: {
  title: string;
  amount: number;
  payerEmail?: string;
  externalReference: string;
}): Promise<CheckoutResult> {
  const baseUrl = getAppBaseUrl();
  const payload: Record<string, unknown> = {
    items: [
      {
        title: input.title,
        quantity: 1,
        unit_price: input.amount,
        currency_id: 'BRL',
      },
    ],
    external_reference: input.externalReference,
    statement_descriptor: 'BARBERPRO',
  };
  if (input.payerEmail) payload.payer = { email: input.payerEmail };
  if (baseUrl) {
    payload.back_urls = {
      success: `${baseUrl}/painel/financeiro?pagamento=aprovado`,
      failure: `${baseUrl}/painel/financeiro?pagamento=falhou`,
      pending: `${baseUrl}/painel/financeiro?pagamento=pendente`,
    };
    payload.auto_return = 'approved';
    payload.notification_url = `${baseUrl}/api/payments/webhook`;
  }

  const body = await providerFetch('mercadopago', 'https://api.mercadopago.com/checkout/preferences', {
    method: 'POST',
    authHeader: mpAuth(),
    body: JSON.stringify(payload),
  });
  const checkoutUrl = (body.init_point as string) ?? (body.sandbox_init_point as string);
  if (!checkoutUrl || typeof body.id !== 'string') {
    throw new PaymentProviderError('mercadopago', 'Resposta inesperada ao criar preferência de checkout.');
  }
  return { checkoutUrl, paymentId: body.id, provider: 'mercadopago', status: 'pending' };
}

async function mpGetPaymentStatus(paymentId: string): Promise<PaymentStatus> {
  const body = await providerFetch(
    'mercadopago',
    `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
    { method: 'GET', authHeader: mpAuth() },
  );
  return mapMpStatus(body.status as string | undefined);
}

/** Mercado Pago: status, referência externa, valor e e-mail de um pagamento. */
export async function getMercadoPagoPayment(paymentId: string): Promise<{
  status: PaymentStatus;
  externalReference?: string;
  amount?: number;
  payerEmail?: string;
}> {
  if (!isPaymentsConfigured()) throw new PaymentsNotConfiguredError('mercadopago');
  const body = await providerFetch(
    'mercadopago',
    `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
    { method: 'GET', authHeader: mpAuth() },
  );
  const payer = body.payer as Record<string, unknown> | undefined;
  return {
    status: mapMpStatus(body.status as string | undefined),
    externalReference: typeof body.external_reference === 'string' ? body.external_reference : undefined,
    amount: typeof body.transaction_amount === 'number' ? body.transaction_amount : undefined,
    payerEmail: typeof payer?.email === 'string' ? payer.email : undefined,
  };
}

function mapMpStatus(status?: string): PaymentStatus {
  switch (status) {
    case 'approved':
      return 'approved';
    case 'pending':
    case 'in_process':
    case 'in_mediation':
    case 'authorized':
      return 'pending';
    case 'rejected':
      return 'rejected';
    case 'cancelled':
      return 'cancelled';
    case 'refunded':
    case 'charged_back':
      return 'refunded';
    default:
      return 'unknown';
  }
}

// ---------------------------------------------------------------------------
// Asaas
// ---------------------------------------------------------------------------

async function asaasCreatePaymentLink(input: {
  name: string;
  description: string;
  amount: number;
  externalReference: string;
}): Promise<CheckoutResult> {
  const body = await providerFetch('asaas', `${asaasBaseUrl()}/v3/paymentLinks`, {
    method: 'POST',
    authHeader: asaasAuth(),
    body: JSON.stringify({
      name: input.name,
      description: input.description,
      value: input.amount,
      billingType: 'UNDEFINED', // link aceita Pix e cartão
      chargeType: 'DETACHED',
      externalReference: input.externalReference,
    }),
  });
  const checkoutUrl = body.url as string | undefined;
  if (!checkoutUrl || typeof body.id !== 'string') {
    throw new PaymentProviderError('asaas', 'Resposta inesperada ao criar link de pagamento.');
  }
  return { checkoutUrl, paymentId: body.id, provider: 'asaas', status: 'pending' };
}

async function asaasGetPaymentStatus(paymentId: string): Promise<PaymentStatus> {
  const body = await providerFetch(
    'asaas',
    `${asaasBaseUrl()}/v3/payments/${encodeURIComponent(paymentId)}`,
    { method: 'GET', authHeader: asaasAuth() },
  );
  return mapAsaasStatus(body.status as string | undefined);
}

function mapAsaasStatus(status?: string): PaymentStatus {
  switch (status) {
    case 'RECEIVED':
    case 'CONFIRMED':
    case 'RECEIVED_IN_CASH':
      return 'approved';
    case 'PENDING':
    case 'AWAITING_RISK_ANALYSIS':
    case 'OVERDUE':
      return 'pending';
    case 'REFUNDED':
    case 'REFUND_REQUESTED':
      return 'refunded';
    case 'CHARGEBACK_REQUESTED':
    case 'CHARGEBACK_DISPUTE':
    case 'AWAITING_CHARGEBACK_REVERSAL':
      return 'refunded';
    default:
      return 'unknown';
  }
}

// ---------------------------------------------------------------------------
// API pública
// ---------------------------------------------------------------------------

/**
 * Cria o checkout de assinatura de um plano (mensalidade).
 * Retorna a URL do checkout hospedado + o id do pagamento no provedor.
 * Lança PaymentsNotConfiguredError se o provedor não estiver configurado.
 */
export async function createPlanCheckout(
  plan: Plan,
  establishmentId: string,
  payerEmail?: string,
): Promise<CheckoutResult> {
  const provider = getPaymentProvider();
  if (!isPaymentsConfigured()) throw new PaymentsNotConfiguredError(provider);
  if (plan.priceBRL <= 0) {
    throw new PaymentProviderError(provider, `O plano ${plan.name} é gratuito e não precisa de checkout.`);
  }

  const title = `BarberPro — Plano ${plan.name} (mensal)`;
  const externalReference = `plan:${plan.id}:est:${establishmentId}`;

  if (provider === 'asaas') {
    return asaasCreatePaymentLink({
      name: title,
      description: plan.description,
      amount: plan.priceBRL,
      externalReference,
    });
  }
  return mpCreatePreference({
    title,
    amount: plan.priceBRL,
    payerEmail,
    externalReference,
  });
}

/**
 * Cria o pagamento de um agendamento (Pix + cartão, via checkout hospedado).
 * Retorna a URL do checkout + o id do pagamento no provedor.
 */
export async function createAppointmentPayment(
  appointment: AppointmentPaymentInput,
  amount: number,
): Promise<CheckoutResult> {
  const provider = getPaymentProvider();
  if (!isPaymentsConfigured()) throw new PaymentsNotConfiguredError(provider);
  if (amount <= 0) {
    throw new PaymentProviderError(provider, 'O valor do agendamento precisa ser maior que zero.');
  }

  const externalReference = appointment.establishmentId
    ? `appointment:${appointment.id}:est:${appointment.establishmentId}`
    : `appointment:${appointment.id}`;

  if (provider === 'asaas') {
    return asaasCreatePaymentLink({
      name: appointment.description,
      description: `Pagamento do agendamento ${appointment.id}`,
      amount,
      externalReference,
    });
  }
  return mpCreatePreference({
    title: appointment.description,
    amount,
    payerEmail: appointment.clientEmail,
    externalReference,
  });
}

/** Consulta o status atual de um pagamento no provedor. */
export async function getPaymentStatus(paymentId: string): Promise<PaymentStatus> {
  const provider = getPaymentProvider();
  if (!isPaymentsConfigured()) throw new PaymentsNotConfiguredError(provider);
  return provider === 'asaas' ? asaasGetPaymentStatus(paymentId) : mpGetPaymentStatus(paymentId);
}

// ---------------------------------------------------------------------------
// Webhook — verificação de assinatura
// ---------------------------------------------------------------------------

export interface WebhookVerifyOptions {
  /** Mercado Pago: valor do header `x-request-id` do webhook. */
  requestId?: string;
}

/**
 * Verifica a assinatura de um webhook.
 *
 * - Mercado Pago: `signature` é o header `x-signature` (`ts=...,v1=...`).
 *   O HMAC-SHA256 é calculado sobre `id:{data.id};request-id:{x-request-id};ts:{ts}`
 *   com o MERCADOPAGO_WEBHOOK_SECRET. Passe `opts.requestId`.
 * - Asaas: `signature` é o header `asaas-access-token`, comparado em tempo
 *   constante com o ASAAS_WEBHOOK_TOKEN.
 *
 * Quando `secret` está vazio (segredo não configurado), retorna `true` —
 * não há como verificar; quem chama deve registrar o aviso e tratar o
 * evento apenas como informativo (modo demo).
 */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string | undefined,
  opts: WebhookVerifyOptions = {},
): boolean {
  if (!secret) return true;
  if (!signature) return false;

  // Mercado Pago: "ts=...,v1=..."
  if (signature.includes('v1=')) {
    const parts = Object.fromEntries(
      signature.split(',').map((kv) => {
        const [k, ...rest] = kv.split('=');
        return [k.trim(), rest.join('=').trim()];
      }),
    );
    const ts = parts.ts;
    const v1 = parts.v1;
    if (!ts || !v1) return false;

    let dataId = '';
    try {
      const parsed = JSON.parse(rawBody) as { data?: { id?: string | number } };
      dataId = String(parsed?.data?.id ?? '');
    } catch {
      return false;
    }
    const manifest = `id:${dataId};request-id:${opts.requestId ?? ''};ts:${ts}`;
    const expected = createHmac('sha256', secret).update(manifest).digest('hex');
    return safeEqualHex(expected, v1);
  }

  // Asaas: token opaco comparado em tempo constante.
  return safeEqualString(signature, secret);
}

function safeEqualHex(a: string, b: string): boolean {
  try {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

function safeEqualString(a: string, b: string): boolean {
  return safeEqualHex(a, b);
}

/** Segredo de webhook do provedor ativo (ou undefined quando não configurado). */
export function getWebhookSecret(): string | undefined {
  return getPaymentProvider() === 'asaas'
    ? process.env.ASAAS_WEBHOOK_TOKEN
    : process.env.MERCADOPAGO_WEBHOOK_SECRET;
}

// ---------------------------------------------------------------------------
// Webhook — normalização do evento
// ---------------------------------------------------------------------------

export interface NormalizedWebhookEvent {
  /** Id do pagamento no provedor (ou da preferência/link, quando for o caso). */
  paymentId: string;
  status: PaymentStatus;
  /** Referência externa que criamos no checkout (plan:... / appointment:...). */
  externalReference?: string;
  amount?: number;
  /** Tipo bruto do evento no provedor (ex.: "payment", "PAYMENT_RECEIVED"). */
  rawType: string;
}

/**
 * Extrai os campos relevantes do payload bruto do webhook, por provedor.
 * Retorna null quando o payload não é um evento de pagamento reconhecível.
 */
export function normalizeWebhookEvent(
  provider: PaymentProvider,
  payload: unknown,
): NormalizedWebhookEvent | null {
  if (!payload || typeof payload !== 'object') return null;
  const body = payload as Record<string, unknown>;

  if (provider === 'mercadopago') {
    // { type: "payment", data: { id: "123" }, ... }
    if (body.type !== 'payment') return null;
    const data = body.data as Record<string, unknown> | undefined;
    const id = data?.id;
    if (id === undefined || id === null) return null;
    return {
      paymentId: String(id),
      // O status definitivo vem de getPaymentStatus(paymentId); o webhook
      // do MP só avisa que algo mudou.
      status: 'unknown',
      rawType: 'payment',
    };
  }

  // Asaas: { event: "PAYMENT_RECEIVED", payment: { id, status, value, externalReference } }
  const event = body.event as string | undefined;
  if (!event || !event.startsWith('PAYMENT_')) return null;
  const payment = body.payment as Record<string, unknown> | undefined;
  if (!payment || typeof payment.id !== 'string') return null;
  return {
    paymentId: payment.id,
    status: mapAsaasStatus(payment.status as string | undefined),
    externalReference:
      typeof payment.externalReference === 'string' ? payment.externalReference : undefined,
    amount: typeof payment.value === 'number' ? payment.value : undefined,
    rawType: event,
  };
}

// Camada de envio de WhatsApp — servidor apenas (nunca importar em client components).
// Provedor configurável por env (padrão: WhatsApp Cloud API oficial):
//   WHATSAPP_PROVIDER=cloud | evolution | zapi
//   Cloud API:    WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_API_VERSION
//   Evolution:    EVOLUTION_API_URL, EVOLUTION_API_KEY, EVOLUTION_INSTANCE
//   Z-API:        ZAPI_INSTANCE_ID, ZAPI_TOKEN, ZAPI_CLIENT_TOKEN
// Nenhuma credencial é hardcoded. Sem provedor configurado, nada é enviado de
// verdade: as funções retornam { sent: false, reason: 'not_configured' } e o
// fallback é o link wa.me (getWhatsAppLink), que abre a conversa no app.

import type { Client } from './types';

export type WhatsAppProvider = 'cloud' | 'evolution' | 'zapi' | 'none';

export interface WhatsAppResult {
  sent: boolean;
  provider?: WhatsAppProvider;
  messageId?: string;
  reason?: 'not_configured' | 'invalid_phone' | 'provider_error';
  error?: string;
}

export interface AppointmentMessageInput {
  clientName: string;
  clientPhone: string;
  serviceName: string;
  professionalName: string;
  /** Data no formato YYYY-MM-DD. */
  date: string;
  /** Horário no formato HH:mm. */
  time: string;
  establishmentName?: string;
}

const DEFAULT_ESTABLISHMENT = 'sua barbearia';

export function getWhatsAppProvider(): WhatsAppProvider {
  const provider = (process.env.WHATSAPP_PROVIDER ?? 'cloud').trim().toLowerCase();
  if (provider === 'evolution') return 'evolution';
  if (provider === 'zapi') return 'zapi';
  return 'cloud';
}

/** Verdadeiro quando o provedor selecionado tem todas as credenciais necessárias. */
export function isWhatsAppConfigured(): boolean {
  const provider = getWhatsAppProvider();
  if (provider === 'cloud') {
    return Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
  }
  if (provider === 'evolution') {
    return Boolean(
      process.env.EVOLUTION_API_URL && process.env.EVOLUTION_API_KEY && process.env.EVOLUTION_INSTANCE,
    );
  }
  // zapi
  return Boolean(
    process.env.ZAPI_INSTANCE_ID && process.env.ZAPI_TOKEN && process.env.ZAPI_CLIENT_TOKEN,
  );
}

/**
 * Normaliza um telefone brasileiro para E.164 sem o '+' (só dígitos, com DDI 55).
 * Aceita formatos como "(74) 98801-0101", "74988010101" ou "5574988010101".
 * Retorna null quando não dá para determinar um número válido (precisa de DDD).
 */
export function normalizePhoneBR(phone: string): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (!digits) return null;
  // Já vem com DDI 55 (12 dígitos fixo ou 13 móvel).
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) return digits;
  // DDD + número (10 dígitos fixo ou 11 móvel).
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  return null;
}

/** Link wa.me — fallback quando o envio automático não está configurado. */
export function getWhatsAppLink(phone: string, message: string): string {
  const normalized = normalizePhoneBR(phone) ?? phone.replace(/\D/g, '');
  return `https://wa.me/${normalized}?text=${encodeURIComponent(message)}`;
}

/** Mascara o telefone para logs (nunca logar o número completo). */
function maskPhone(e164: string): string {
  return `****${e164.slice(-4)}`;
}

function formatDateBR(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR');
}

async function sendViaCloudApi(to: string, body: string): Promise<WhatsAppResult> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN as string;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID as string;
  const version = (process.env.WHATSAPP_API_VERSION ?? 'v21.0').trim();
  const res = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { preview_url: false, body },
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    messages?: { id: string }[];
    error?: { message?: string };
  };
  if (!res.ok) {
    return {
      sent: false,
      provider: 'cloud',
      reason: 'provider_error',
      error: data.error?.message ?? `Cloud API respondeu HTTP ${res.status}`,
    };
  }
  return { sent: true, provider: 'cloud', messageId: data.messages?.[0]?.id };
}

async function sendViaEvolution(to: string, body: string): Promise<WhatsAppResult> {
  const baseUrl = (process.env.EVOLUTION_API_URL as string).replace(/\/$/, '');
  const apiKey = process.env.EVOLUTION_API_KEY as string;
  const instance = process.env.EVOLUTION_INSTANCE as string;
  const res = await fetch(`${baseUrl}/message/sendText/${encodeURIComponent(instance)}`, {
    method: 'POST',
    headers: { apikey: apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: to, text: body }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    key?: { id?: string };
    message?: string;
  };
  if (!res.ok) {
    return {
      sent: false,
      provider: 'evolution',
      reason: 'provider_error',
      error: data.message ?? `Evolution API respondeu HTTP ${res.status}`,
    };
  }
  return { sent: true, provider: 'evolution', messageId: data.key?.id };
}

async function sendViaZApi(to: string, body: string): Promise<WhatsAppResult> {
  const instanceId = process.env.ZAPI_INSTANCE_ID as string;
  const token = process.env.ZAPI_TOKEN as string;
  const clientToken = process.env.ZAPI_CLIENT_TOKEN as string;
  const res = await fetch(
    `https://api.z-api.io/instances/${instanceId}/token/${token}/send-text`,
    {
      method: 'POST',
      headers: { 'Client-Token': clientToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: to, message: body }),
    },
  );
  const data = (await res.json().catch(() => ({}))) as {
    messageId?: string;
    error?: string;
  };
  if (!res.ok) {
    return {
      sent: false,
      provider: 'zapi',
      reason: 'provider_error',
      error: data.error ?? `Z-API respondeu HTTP ${res.status}`,
    };
  }
  return { sent: true, provider: 'zapi', messageId: data.messageId };
}

/**
 * Envia uma mensagem de texto pelo provedor configurado.
 * Não envia nada real quando o provedor não está configurado.
 */
export async function sendWhatsAppMessage(to: string, body: string): Promise<WhatsAppResult> {
  const normalized = normalizePhoneBR(to);
  if (!normalized) {
    console.warn('[whatsapp] telefone inválido, mensagem não enviada');
    return { sent: false, reason: 'invalid_phone' };
  }
  if (!body.trim()) {
    return { sent: false, reason: 'provider_error', error: 'Mensagem vazia.' };
  }
  const provider = getWhatsAppProvider();
  if (!isWhatsAppConfigured()) {
    console.info(
      `[whatsapp] provedor "${provider}" não configurado — mensagem não enviada para ${maskPhone(normalized)}. ` +
        `Fallback: ${getWhatsAppLink(normalized, body)}`,
    );
    return { sent: false, provider, reason: 'not_configured' };
  }
  try {
    const result =
      provider === 'evolution'
        ? await sendViaEvolution(normalized, body)
        : provider === 'zapi'
          ? await sendViaZApi(normalized, body)
          : await sendViaCloudApi(normalized, body);
    if (result.sent) {
      console.info(`[whatsapp] enviado via ${provider} para ${maskPhone(normalized)}`);
    } else {
      console.error(`[whatsapp] falha via ${provider} para ${maskPhone(normalized)}: ${result.error}`);
    }
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro desconhecido ao enviar WhatsApp.';
    console.error(`[whatsapp] erro via ${provider}: ${message}`);
    return { sent: false, provider, reason: 'provider_error', error: message };
  }
}

export function buildAppointmentReminderText(input: AppointmentMessageInput): string {
  const firstName = input.clientName.split(' ')[0];
  const establishment = input.establishmentName ?? DEFAULT_ESTABLISHMENT;
  return (
    `Olá, ${firstName}! Aqui é da ${establishment} 💈\n\n` +
    `Passando para lembrar do seu horário:\n` +
    `📅 ${formatDateBR(input.date)} às ${input.time}\n` +
    `✂️ ${input.serviceName} com ${input.professionalName}\n\n` +
    `Qualquer imprevisto, é só responder esta mensagem. Te esperamos!`
  );
}

export function buildAppointmentConfirmationText(input: AppointmentMessageInput): string {
  const firstName = input.clientName.split(' ')[0];
  const establishment = input.establishmentName ?? DEFAULT_ESTABLISHMENT;
  return (
    `Olá, ${firstName}! Seu horário na ${establishment} está confirmado ✅\n\n` +
    `📅 ${formatDateBR(input.date)} às ${input.time}\n` +
    `✂️ ${input.serviceName} com ${input.professionalName}\n\n` +
    `Se precisar remarcar ou cancelar, responda esta mensagem. Até lá!`
  );
}

export function sendAppointmentReminder(input: AppointmentMessageInput): Promise<WhatsAppResult> {
  return sendWhatsAppMessage(input.clientPhone, buildAppointmentReminderText(input));
}

export function sendAppointmentConfirmation(
  input: AppointmentMessageInput,
): Promise<WhatsAppResult> {
  return sendWhatsAppMessage(input.clientPhone, buildAppointmentConfirmationText(input));
}

export function buildReturnMessageText(client: Client, establishmentName?: string): string {
  const firstName = client.name.split(' ')[0];
  const establishment = establishmentName ?? DEFAULT_ESTABLISHMENT;
  return (
    `Olá, ${firstName}! Faz um tempo que você não aparece na ${establishment}. Sentimos sua falta! ` +
    `Que tal agendar um horário esta semana? Temos horários livres esperando por você.`
  );
}

export function sendReturnMessage(
  client: Client,
  establishmentName?: string,
): Promise<WhatsAppResult> {
  return sendWhatsAppMessage(client.phone, buildReturnMessageText(client, establishmentName));
}

export function buildBirthdayMessageText(client: Client, establishmentName?: string): string {
  const firstName = client.name.split(' ')[0];
  const establishment = establishmentName ?? DEFAULT_ESTABLISHMENT;
  return (
    `Parabéns, ${firstName}! 🎂 A equipe da ${establishment} deseja um feliz aniversário, ` +
    `com muita saúde e sucesso. Você merece um corte por nossa conta esta semana — agende seu horário!`
  );
}

export function sendBirthdayMessage(
  client: Client,
  establishmentName?: string,
): Promise<WhatsAppResult> {
  return sendWhatsAppMessage(client.phone, buildBirthdayMessageText(client, establishmentName));
}

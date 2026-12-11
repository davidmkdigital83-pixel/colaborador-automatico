// Envio de e-mail transacional — servidor apenas (nunca importar em client components).
// Provedor configurável por env:
//   EMAIL_PROVIDER=resend | smtp
//   Resend: RESEND_API_KEY, EMAIL_FROM
//   SMTP:   SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, EMAIL_FROM
// Nenhuma credencial é hardcoded. Sem provedor configurado, nada é enviado:
// as funções apenas logam e retornam { sent: false, reason: 'not_configured' }.
//
// IMPORTANTE: confirmação de cadastro e recuperação de senha são responsabilidade
// do Supabase Auth (e-mail de verificação / reset nativos) — não reimplementar aqui.

import net from 'node:net';
import tls from 'node:tls';

export type EmailProvider = 'resend' | 'smtp' | 'none';

export interface EmailResult {
  sent: boolean;
  provider?: EmailProvider;
  messageId?: string;
  reason?: 'not_configured' | 'invalid_email' | 'provider_error';
  error?: string;
}

export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface AppointmentEmailInput {
  to: string;
  clientName: string;
  serviceName: string;
  professionalName: string;
  /** Data no formato YYYY-MM-DD. */
  date: string;
  /** Horário no formato HH:mm. */
  time: string;
  establishmentName?: string;
}

const DEFAULT_ESTABLISHMENT = 'sua barbearia';

function esc(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function getEmailProvider(): EmailProvider {
  const provider = (process.env.EMAIL_PROVIDER ?? 'resend').trim().toLowerCase();
  if (provider === 'smtp') return 'smtp';
  return 'resend';
}

/** Verdadeiro quando o provedor selecionado tem todas as credenciais necessárias. */
export function isEmailConfigured(): boolean {
  const provider = getEmailProvider();
  if (provider === 'smtp') {
    return Boolean(
      process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && process.env.EMAIL_FROM,
    );
  }
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function formatDateBR(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR');
}

function encodeSubject(subject: string): string {
  return /[^\x00-\x7F]/.test(subject)
    ? `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`
    : subject;
}

async function sendViaResend(input: SendEmailInput): Promise<EmailResult> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY as string}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM as string,
      to: [input.to],
      subject: input.subject,
      html: input.html,
      text: input.text,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
  if (!res.ok) {
    return {
      sent: false,
      provider: 'resend',
      reason: 'provider_error',
      error: data.message ?? `Resend respondeu HTTP ${res.status}`,
    };
  }
  return { sent: true, provider: 'resend', messageId: data.id };
}

// ---- Cliente SMTP mínimo (sem dependências externas) ----
// Suporta TLS implícito (porta 465) e STARTTLS (porta 587), com AUTH LOGIN.

interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
}

class SmtpClient {
  private socket!: net.Socket | tls.TLSSocket;
  private buf = '';
  private lineQueue: string[] = [];
  private lineWaiters: Array<(line: string) => void> = [];

  private onData = (chunk: Buffer) => {
    this.buf += chunk.toString('utf8');
    let idx: number;
    while ((idx = this.buf.indexOf('\r\n')) !== -1) {
      const line = this.buf.slice(0, idx);
      this.buf = this.buf.slice(idx + 2);
      const waiter = this.lineWaiters.shift();
      if (waiter) waiter(line);
      else this.lineQueue.push(line);
    }
  };

  private readLine(): Promise<string> {
    const queued = this.lineQueue.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve) => this.lineWaiters.push(resolve));
  }

  /** Lê uma resposta SMTP (inclusive multi-linha: "250-..." até "250 ..."). */
  private async readReply(): Promise<{ code: number; text: string }> {
    const lines: string[] = [];
    for (;;) {
      const line = await this.readLine();
      lines.push(line);
      if (/^\d{3} /.test(line) || !/^\d{3}-/.test(line)) break;
    }
    const last = lines[lines.length - 1] ?? '';
    return { code: Number(last.slice(0, 3)), text: lines.join('\n') };
  }

  private async command(cmd: string, expectCode: number): Promise<void> {
    this.socket.write(`${cmd}\r\n`);
    const reply = await this.readReply();
    if (reply.code !== expectCode) {
      throw new Error(`SMTP "${cmd.split(' ')[0]}" respondeu ${reply.code}: ${reply.text}`);
    }
  }

  private async waitConnected(useTls: boolean): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      const done = () => {
        this.socket.off('error', onError);
        resolve();
      };
      this.socket.once('error', onError);
      if (useTls) (this.socket as tls.TLSSocket).once('secureConnect', done);
      else this.socket.once('connect', done);
    });
  }

  async sendMail(cfg: SmtpConfig, from: string, to: string, rawMessage: string): Promise<void> {
    const useTls = cfg.port === 465;
    try {
      this.socket = useTls
        ? tls.connect(cfg.port, cfg.host, { servername: cfg.host })
        : net.connect(cfg.port, cfg.host);
      this.socket.setTimeout(20000);
      this.socket.on('data', this.onData);
      this.socket.on('timeout', () => this.socket.destroy(new Error('SMTP timeout')));
      await this.waitConnected(useTls);

      const greeting = await this.readReply();
      if (greeting.code !== 220) throw new Error(`SMTP greeting ${greeting.code}: ${greeting.text}`);

      await this.command('EHLO barberpro', 250);

      if (!useTls && cfg.port === 587) {
        await this.command('STARTTLS', 220);
        const plain = this.socket;
        plain.removeListener('data', this.onData);
        this.socket = tls.connect({ socket: plain as net.Socket, servername: cfg.host });
        this.socket.setTimeout(20000);
        this.socket.on('data', this.onData);
        await this.waitConnected(true);
        await this.command('EHLO barberpro', 250);
      }

      await this.command('AUTH LOGIN', 334);
      await this.command(Buffer.from(cfg.user, 'utf8').toString('base64'), 334);
      await this.command(Buffer.from(cfg.pass, 'utf8').toString('base64'), 235);
      await this.command(`MAIL FROM:<${from}>`, 250);
      await this.command(`RCPT TO:<${to}>`, 250);
      await this.command('DATA', 354);
      // Dot-stuffing: linhas que começam com "." ganham um "." extra.
      const stuffed = rawMessage.replace(/^\./gm, '..');
      this.socket.write(`${stuffed}\r\n.\r\n`);
      const dataReply = await this.readReply();
      if (dataReply.code !== 250) {
        throw new Error(`SMTP DATA respondeu ${dataReply.code}: ${dataReply.text}`);
      }
      await this.command('QUIT', 221);
    } finally {
      this.socket?.destroy();
    }
  }
}

function buildRawMessage(from: string, input: SendEmailInput): string {
  const boundary = `barberpro-${Date.now().toString(36)}`;
  const text = input.text ?? input.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return [
    `From: ${from}`,
    `To: ${input.to}`,
    `Subject: ${encodeSubject(input.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    text,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    input.html,
    '',
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

async function sendViaSmtp(input: SendEmailInput): Promise<EmailResult> {
  const from = process.env.EMAIL_FROM as string;
  const cfg: SmtpConfig = {
    host: process.env.SMTP_HOST as string,
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER as string,
    pass: process.env.SMTP_PASS as string,
  };
  try {
    await new SmtpClient().sendMail(cfg, from, input.to, buildRawMessage(from, input));
    return { sent: true, provider: 'smtp' };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro desconhecido no SMTP.';
    return { sent: false, provider: 'smtp', reason: 'provider_error', error: message };
  }
}

/**
 * Envia um e-mail transacional pelo provedor configurado.
 * Não envia nada real quando o provedor não está configurado.
 */
export async function sendEmail(input: SendEmailInput): Promise<EmailResult> {
  if (!isValidEmail(input.to)) {
    return { sent: false, reason: 'invalid_email', error: 'E-mail de destino inválido.' };
  }
  if (!input.subject.trim() || !input.html.trim()) {
    return { sent: false, reason: 'provider_error', error: 'Assunto e corpo são obrigatórios.' };
  }
  const provider = getEmailProvider();
  if (!isEmailConfigured()) {
    console.info(
      `[email] provedor "${provider}" não configurado — e-mail para ${input.to} não enviado.`,
    );
    return { sent: false, provider, reason: 'not_configured' };
  }
  try {
    const result = provider === 'smtp' ? await sendViaSmtp(input) : await sendViaResend(input);
    if (result.sent) console.info(`[email] enviado via ${provider} para ${input.to}`);
    else console.error(`[email] falha via ${provider} para ${input.to}: ${result.error}`);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro desconhecido ao enviar e-mail.';
    console.error(`[email] erro via ${provider}: ${message}`);
    return { sent: false, provider, reason: 'provider_error', error: message };
  }
}

export function sendAppointmentConfirmationEmail(
  input: AppointmentEmailInput,
): Promise<EmailResult> {
  const firstName = input.clientName.split(' ')[0];
  const establishment = input.establishmentName ?? DEFAULT_ESTABLISHMENT;
  const dateBR = formatDateBR(input.date);
  return sendEmail({
    to: input.to,
    subject: `Horário confirmado — ${establishment} (${dateBR} às ${input.time})`,
    html: [
      `<p>Olá, ${esc(firstName)}!</p>`,
      `<p>Seu horário na <strong>${esc(establishment)}</strong> está confirmado:</p>`,
      `<ul><li><strong>Data:</strong> ${dateBR} às ${esc(input.time)}</li>`,
      `<li><strong>Serviço:</strong> ${esc(input.serviceName)}</li>`,
      `<li><strong>Profissional:</strong> ${esc(input.professionalName)}</li></ul>`,
      `<p>Se precisar remarcar ou cancelar, responda este e-mail. Até lá!</p>`,
    ].join('\n'),
    text:
      `Olá, ${firstName}! Seu horário na ${establishment} está confirmado: ` +
      `${dateBR} às ${input.time} — ${input.serviceName} com ${input.professionalName}.`,
  });
}

export function sendWelcomeEmail(input: { to: string; name: string }): Promise<EmailResult> {
  const firstName = input.name.split(' ')[0];
  return sendEmail({
    to: input.to,
    subject: `Bem-vindo(a) à ${DEFAULT_ESTABLISHMENT}!`,
    html: [
      `<p>Olá, ${esc(firstName)}! Bem-vindo(a) à ${DEFAULT_ESTABLISHMENT}.</p>`,
      `<p>Seu cadastro foi criado com sucesso. Agora você pode agendar seus horários ` +
        `online e receber lembretes automáticos por WhatsApp e e-mail.</p>`,
      `<p>Te esperamos na cadeira! 💈</p>`,
    ].join('\n'),
    text:
      `Olá, ${firstName}! Bem-vindo(a) à ${DEFAULT_ESTABLISHMENT}. ` +
      `Seu cadastro foi criado com sucesso.`,
  });
}

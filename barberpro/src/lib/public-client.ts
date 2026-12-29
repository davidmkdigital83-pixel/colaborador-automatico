'use client';

// Páginas públicas (busca, barbearia, agendar, meus agendamentos).
// - Supabase: chama as rotas /api/public/* (o servidor filtra o que é público).
// - Modo demo: lê e grava no localStorage, com a barbearia de exemplo.

import { getSupabaseBrowser, isDemoMode } from './auth';
import { slotsFor } from './booking';
import { demoCollection, saveDemoCollection, seedEstablishment } from './data';
import { DEFAULT_SETTINGS, type EstablishmentSettings } from './settings';
import type { PublicBundle, PublicEstablishment, PublicProfessional } from './public-server';
import type { Appointment, Client, Package, Product, Professional, Review, Service } from './types';

export type { PublicBundle, PublicEstablishment, PublicProfessional };

export const DEMO_SLUG = seedEstablishment.slug;

export interface MyAppointment extends Appointment {
  establishmentId: string;
  establishmentName: string;
  establishmentSlug: string;
  serviceName: string;
  professionalName: string;
  reviewed: boolean;
}

export interface Me {
  name: string;
  email: string;
  appointments: MyAppointment[];
}

// ------------------------------------------------------------------
// Sessão do cliente
// ------------------------------------------------------------------

interface DemoClient {
  id: string;
  name: string;
  phone: string;
  email: string;
}

const DEMO_SESSION_KEY = 'barber-client';

function demoSession(): DemoClient | null {
  try {
    const raw = localStorage.getItem(DEMO_SESSION_KEY);
    return raw ? (JSON.parse(raw) as DemoClient) : null;
  } catch {
    return null;
  }
}

/** Entra no modo demo (sem senha real): acha ou cria o cliente pelo e-mail/telefone. */
export function demoLogin(input: { name?: string; phone?: string; email?: string }): DemoClient | null {
  const clients = demoCollection('clients') as Client[];
  const email = (input.email ?? '').trim().toLowerCase();
  const digits = (input.phone ?? '').replace(/\D/g, '');
  let client = clients.find(
    (c) =>
      (email && c.email.toLowerCase() === email) ||
      (digits && c.phone.replace(/\D/g, '') === digits),
  );
  if (!client) {
    if (!input.name && !email) return null;
    client = {
      id: `cli-${Date.now().toString(36)}`,
      name: input.name?.trim() || email.split('@')[0],
      phone: input.phone?.trim() ?? '',
      email,
      birthDate: '',
      notes: 'Cadastrado pelo agendamento online.',
      address: '',
    };
    saveDemoCollection('clients', [...clients, client]);
  }
  const session = { id: client.id, name: client.name, phone: client.phone, email: client.email };
  localStorage.setItem(DEMO_SESSION_KEY, JSON.stringify(session));
  return session;
}

export function demoLogout() {
  localStorage.removeItem(DEMO_SESSION_KEY);
}

async function accessToken(): Promise<string | null> {
  const sb = getSupabaseBrowser();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Há um cliente logado? */
export async function isLoggedIn(): Promise<boolean> {
  if (isDemoMode()) return demoSession() !== null;
  return (await accessToken()) !== null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(path: string, init?: RequestInit & { auth?: boolean }): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init?.auth) {
    const token = await accessToken();
    if (!token) throw new ApiError(401, 'Entre na sua conta para continuar.');
    headers.authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, { ...init, headers: { ...headers, ...(init?.headers as object) } });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? 'Não foi possível completar a ação.');
  return json;
}

// ------------------------------------------------------------------
// Demo: a barbearia de exemplo, a partir do localStorage
// ------------------------------------------------------------------

function demoSettings(): EstablishmentSettings {
  const docs = demoCollection('docs') as { id: string; value: EstablishmentSettings }[];
  const v = docs.find((d) => d.id === 'settings')?.value;
  if (v) return { ...DEFAULT_SETTINGS, ...v, info: { ...DEFAULT_SETTINGS.info, ...v.info } };
  return {
    ...DEFAULT_SETTINGS,
    info: { ...DEFAULT_SETTINGS.info, name: seedEstablishment.name, phone: seedEstablishment.phone, address: seedEstablishment.address },
    description: seedEstablishment.description,
    hours: DEFAULT_SETTINGS.hours.map((h) => (h.day === 'Sábado' ? { ...h, close: '17:00' } : h)),
  };
}

function demoBundle(): PublicBundle {
  const s = demoSettings();
  const reviews = demoCollection('reviews') as Review[];
  const avg = reviews.length ? reviews.reduce((a, r) => a + r.rating, 0) / reviews.length : 0;
  return {
    establishment: {
      id: 'demo',
      slug: DEMO_SLUG,
      name: s.info.name || seedEstablishment.name,
      city: seedEstablishment.city,
      state: seedEstablishment.state,
      address: s.info.address || seedEstablishment.address,
      phone: s.info.phone || seedEstablishment.phone,
      description: s.description || seedEstablishment.description,
      instagram: s.info.instagram,
      rating: Math.round(avg * 10) / 10,
      reviewCount: reviews.length,
      hours: s.hours,
      payments: s.payments,
    },
    services: demoCollection('services') as Service[],
    professionals: (demoCollection('professionals') as Professional[]).map((p) => ({
      id: p.id,
      name: p.name,
      photoInitials: p.photoInitials,
      serviceIds: p.serviceIds,
      workDays: p.workDays,
      workStart: p.workStart,
      workEnd: p.workEnd,
    })),
    products: demoCollection('products') as Product[],
    packages: demoCollection('packages') as Package[],
    reviews: reviews
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((r) => ({
        id: r.id,
        clientName: r.clientName.split(' ')[0],
        rating: r.rating,
        comment: r.comment,
        professionalId: r.professionalId,
        date: r.date,
      })),
  };
}

// ------------------------------------------------------------------
// API pública
// ------------------------------------------------------------------

export async function searchEstablishments(q: string): Promise<PublicEstablishment[]> {
  if (isDemoMode()) {
    const est = demoBundle().establishment;
    const term = q.trim().toLowerCase();
    const hit = !term || `${est.name} ${est.city}`.toLowerCase().includes(term);
    return hit ? [est] : [];
  }
  const r = await api<{ establishments: PublicEstablishment[] }>(
    `/api/public/establishments?q=${encodeURIComponent(q)}`,
  );
  return r.establishments;
}

export async function getEstablishment(slug: string): Promise<PublicBundle> {
  if (isDemoMode()) {
    if (slug && slug !== DEMO_SLUG) throw new ApiError(404, 'Barbearia não encontrada.');
    return demoBundle();
  }
  return api<PublicBundle>(`/api/public/establishment?slug=${encodeURIComponent(slug)}`);
}

export async function getSlots(input: {
  slug: string;
  date: string;
  serviceId: string;
  professionalId: string;
}): Promise<string[]> {
  if (isDemoMode()) {
    const b = demoBundle();
    const service = b.services.find((s) => s.id === input.serviceId);
    const professional = b.professionals.find((p) => p.id === input.professionalId);
    if (!service || !professional) return [];
    return slotsFor({
      date: input.date,
      service,
      professional,
      services: b.services,
      appointments: demoCollection('appointments') as Appointment[],
      hours: b.establishment.hours,
    });
  }
  const qs = new URLSearchParams(input).toString();
  return (await api<{ slots: string[] }>(`/api/public/slots?${qs}`)).slots;
}

export async function book(input: {
  slug: string;
  serviceId: string;
  professionalId: string;
  date: string;
  time: string;
  phone?: string;
}): Promise<{ appointment: Appointment; sentWhatsApp?: boolean; sentEmail?: boolean }> {
  if (isDemoMode()) {
    const me = demoSession();
    if (!me) throw new ApiError(401, 'Entre na sua conta para continuar.');
    const free = await getSlots(input);
    if (!free.includes(input.time)) throw new ApiError(409, 'Esse horário não está mais livre. Escolha outro.');
    const service = (demoCollection('services') as Service[]).find((s) => s.id === input.serviceId)!;
    const appointment: Appointment = {
      id: `apt-${Date.now().toString(36)}`,
      clientId: me.id,
      serviceId: input.serviceId,
      professionalId: input.professionalId,
      date: input.date,
      time: input.time,
      status: 'agendado',
      price: service.price,
      source: 'online',
      createdAt: new Date().toISOString(),
    };
    saveDemoCollection('appointments', [...(demoCollection('appointments') as Appointment[]), appointment]);
    return { appointment };
  }
  return api('/api/public/book', { method: 'POST', body: JSON.stringify(input), auth: true });
}

export async function getMe(): Promise<Me> {
  if (isDemoMode()) {
    const me = demoSession();
    if (!me) throw new ApiError(401, 'Entre na sua conta para continuar.');
    const b = demoBundle();
    const reviews = demoCollection('reviews') as (Review & { appointmentId?: string })[];
    const appointments = (demoCollection('appointments') as Appointment[])
      .filter((a) => a.clientId === me.id)
      .map((a) => ({
        ...a,
        establishmentId: 'demo',
        establishmentName: b.establishment.name,
        establishmentSlug: DEMO_SLUG,
        serviceName: b.services.find((s) => s.id === a.serviceId)?.name ?? 'Serviço',
        professionalName: b.professionals.find((p) => p.id === a.professionalId)?.name ?? '—',
        reviewed: reviews.some((r) => r.appointmentId === a.id),
      }))
      .sort((x, y) => `${y.date} ${y.time}`.localeCompare(`${x.date} ${x.time}`));
    return { name: me.name, email: me.email, appointments };
  }
  return api<Me>('/api/public/me', { auth: true });
}

export async function cancelAppointment(a: MyAppointment): Promise<void> {
  if (isDemoMode()) {
    const list = demoCollection('appointments') as Appointment[];
    saveDemoCollection(
      'appointments',
      list.map((x) => (x.id === a.id ? { ...x, status: 'cancelado' } : x)),
    );
    return;
  }
  await api('/api/public/me', {
    method: 'POST',
    auth: true,
    body: JSON.stringify({ action: 'cancel', establishmentId: a.establishmentId, appointmentId: a.id }),
  });
}

export async function reviewAppointment(a: MyAppointment, rating: number, comment: string): Promise<void> {
  if (isDemoMode()) {
    const me = demoSession();
    const list = demoCollection('reviews') as Review[];
    saveDemoCollection('reviews', [
      ...list,
      {
        id: `rev-${Date.now().toString(36)}`,
        clientId: a.clientId,
        clientName: me?.name ?? 'Cliente',
        professionalId: a.professionalId,
        serviceId: a.serviceId,
        appointmentId: a.id,
        rating,
        comment,
        date: new Date().toISOString().slice(0, 10),
      },
    ]);
    return;
  }
  await api('/api/public/me', {
    method: 'POST',
    auth: true,
    body: JSON.stringify({
      action: 'review',
      establishmentId: a.establishmentId,
      appointmentId: a.id,
      rating,
      comment,
    }),
  });
}

/** fetch com o token da sessão (rotas que exigem o dono logado). */
export async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await accessToken();
  return fetch(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

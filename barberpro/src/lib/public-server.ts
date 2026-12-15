// Dados públicos da barbearia — SOMENTE NO SERVIDOR (service role).
//
// As páginas públicas (busca, página da barbearia, agendamento e
// "Meus agendamentos") nunca leem `records` direto do navegador: passam
// pelas rotas /api/public/*, que usam estas funções e devolvem só os
// campos que podem ser públicos (sem comissão, telefone de profissional,
// dados de outros clientes etc.).

import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getSupabaseAdmin } from './supabase-admin';
import { normalizeCollection } from './data';
import { DEFAULT_SETTINGS, type EstablishmentSettings } from './settings';
import type { Appointment, Client, Package, Product, Professional, Review, Service } from './types';

export interface PublicEstablishment {
  id: string;
  slug: string;
  name: string;
  city: string;
  state: string;
  address: string;
  phone: string;
  description: string;
  instagram: string;
  rating: number;
  reviewCount: number;
  hours: EstablishmentSettings['hours'];
  payments: string[];
}

export interface PublicProfessional {
  id: string;
  name: string;
  photoInitials: string;
  serviceIds: string[];
  workDays: string[];
  workStart: string;
  workEnd: string;
}

export interface PublicReview {
  id: string;
  clientName: string;
  rating: number;
  comment: string;
  professionalId: string;
  date: string;
}

export interface PublicBundle {
  establishment: PublicEstablishment;
  services: Service[];
  professionals: PublicProfessional[];
  products: Product[];
  packages: Package[];
  reviews: PublicReview[];
}

export function admin(): SupabaseClient {
  const a = getSupabaseAdmin();
  if (!a) throw new PublicError(503, 'Supabase não configurado no servidor.');
  return a;
}

export class PublicError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function loadCollection<T>(estId: string, name: string): Promise<T[]> {
  const out: T[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await admin()
      .from('records')
      .select('id, data')
      .eq('establishment_id', estId)
      .eq('collection', name)
      .order('created_at', { ascending: true })
      .range(from, from + page - 1);
    if (error) throw new PublicError(500, error.message);
    for (const r of data ?? []) out.push({ ...(r.data as object), id: r.id } as T);
    if (!data || data.length < page) break;
  }
  return normalizeCollection(name, out) as T[];
}

export async function upsertRecord<T extends { id: string }>(estId: string, name: string, item: T) {
  const { id, ...data } = item;
  const { error } = await admin()
    .from('records')
    .upsert({ establishment_id: estId, collection: name, id, data });
  if (error) throw new PublicError(500, error.message);
}

async function loadSettings(estId: string): Promise<EstablishmentSettings> {
  const { data } = await admin()
    .from('records')
    .select('data')
    .eq('establishment_id', estId)
    .eq('collection', 'docs')
    .eq('id', 'settings')
    .maybeSingle();
  const value = (data?.data as { value?: Partial<EstablishmentSettings> } | null)?.value ?? {};
  return {
    info: { ...DEFAULT_SETTINGS.info, ...(value.info ?? {}) },
    hours: value.hours?.length ? value.hours : DEFAULT_SETTINGS.hours,
    payments: value.payments ?? DEFAULT_SETTINGS.payments,
    description: value.description ?? '',
  };
}

type EstRow = {
  id: string;
  slug: string;
  name: string;
  city: string | null;
  state: string | null;
  address: string | null;
  phone: string | null;
  description: string | null;
};

function toPublic(row: EstRow, settings: EstablishmentSettings, reviews: Review[]): PublicEstablishment {
  const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : 0;
  return {
    id: row.id,
    slug: row.slug,
    name: settings.info.name || row.name,
    city: row.city ?? '',
    state: row.state ?? '',
    address: settings.info.address || row.address || '',
    phone: settings.info.phone || row.phone || '',
    description: settings.description || row.description || '',
    instagram: settings.info.instagram,
    rating: Math.round(avg * 10) / 10,
    reviewCount: reviews.length,
    hours: settings.hours,
    payments: settings.payments,
  };
}

export async function findEstablishment(slug: string): Promise<EstRow> {
  const { data, error } = await admin()
    .from('establishments')
    .select('id, slug, name, city, state, address, phone, description')
    .eq('slug', slug)
    .maybeSingle();
  if (error) throw new PublicError(500, error.message);
  if (!data) throw new PublicError(404, 'Barbearia não encontrada.');
  return data as EstRow;
}

export function publicProfessional(p: Professional): PublicProfessional {
  return {
    id: p.id,
    name: p.name,
    photoInitials: p.photoInitials,
    serviceIds: p.serviceIds,
    workDays: p.workDays,
    workStart: p.workStart,
    workEnd: p.workEnd,
  };
}

export async function getPublicBundle(slug: string): Promise<PublicBundle> {
  const row = await findEstablishment(slug);
  const [settings, services, professionals, products, packages, reviews] = await Promise.all([
    loadSettings(row.id),
    loadCollection<Service>(row.id, 'services'),
    loadCollection<Professional>(row.id, 'professionals'),
    loadCollection<Product>(row.id, 'products'),
    loadCollection<Package>(row.id, 'packages'),
    loadCollection<Review>(row.id, 'reviews'),
  ]);
  return {
    establishment: toPublic(row, settings, reviews),
    services,
    professionals: professionals.map(publicProfessional),
    products,
    packages,
    reviews: reviews
      .slice()
      .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
      .map((r) => ({
        id: r.id,
        clientName: (r.clientName ?? '').split(' ')[0] || 'Cliente',
        rating: r.rating,
        comment: r.comment,
        professionalId: r.professionalId,
        date: r.date,
      })),
  };
}

export async function searchEstablishments(q: string): Promise<PublicEstablishment[]> {
  let query = admin()
    .from('establishments')
    .select('id, slug, name, city, state, address, phone, description')
    .not('slug', 'is', null)
    .order('created_at', { ascending: false })
    .limit(50);
  const term = q.trim().replace(/[%,()]/g, ' ');
  if (term) query = query.or(`name.ilike.%${term}%,city.ilike.%${term}%`);
  const { data, error } = await query;
  if (error) throw new PublicError(500, error.message);
  const rows = (data ?? []) as EstRow[];
  return Promise.all(
    rows.map(async (row) => {
      const [settings, reviews] = await Promise.all([
        loadSettings(row.id),
        loadCollection<Review>(row.id, 'reviews'),
      ]);
      return toPublic(row, settings, reviews);
    }),
  );
}

export async function getSettings(estId: string) {
  return loadSettings(estId);
}

/** Usuário do token Bearer (cliente logado). */
export async function userFromRequest(req: Request): Promise<User> {
  const auth = req.headers.get('authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) throw new PublicError(401, 'Entre na sua conta para continuar.');
  const { data, error } = await admin().auth.getUser(token);
  if (error || !data.user) throw new PublicError(401, 'Sessão expirada. Entre de novo.');
  return data.user;
}

export function errorResponse(err: unknown) {
  if (err instanceof PublicError) return Response.json({ error: err.message }, { status: err.status });
  console.error('[api/public] erro inesperado:', err);
  return Response.json({ error: 'Erro interno.' }, { status: 500 });
}

export type { Appointment, Client };

/**
 * Exige um dono logado (token Bearer com app_metadata.establishment_id).
 * Sem Supabase configurado (desenvolvimento/demo), devolve null e deixa
 * passar — as rotas de envio só funcionam de verdade com credenciais.
 */
export async function requireOwner(req: Request): Promise<string | null> {
  if (!getSupabaseAdmin()) return null;
  const user = await userFromRequest(req);
  const est = (user.app_metadata as Record<string, unknown> | undefined)?.establishment_id;
  if (typeof est !== 'string' || !est) throw new PublicError(403, 'Apenas o dono da barbearia pode fazer isso.');
  return est;
}

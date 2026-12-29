// Camada de dados (demo) — barbearia fictícia "Navalha & Cia — Irecê/BA"
// Persistência em localStorage (chave 'barber-demo-v1') com fallback aos seeds.

import type {
  Appointment,
  Client,
  Establishment,
  FinancialTx,
  LoyaltyPoint,
  Package,
  Product,
  Professional,
  Review,
  Service,
  StockItem,
} from './types';

export type {
  Appointment,
  Client,
  Establishment,
  FinancialTx,
  LoyaltyPoint,
  Package,
  Product,
  Professional,
  Review,
  Service,
  StockItem,
} from './types';


function isoDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export const seedEstablishment: Establishment = {
  id: 'est-1',
  name: 'Navalha & Cia',
  slug: 'navalha-e-cia-irece',
  city: 'Irecê',
  state: 'BA',
  address: 'Av. Primeiro de Janeiro, 480 — Centro, Irecê/BA',
  phone: '(74) 99999-0000',
  rating: 4.9,
  reviewCount: 132,
  description:
    'Barbearia clássica com toque moderno no coração de Irecê. Corte preciso, barba desenhada e aquele atendimento de quem conhece você pelo nome.',
  coverColor: '#2f9bff',
  logoInitials: 'NC',
  amenities: ['Wi-Fi', 'Ar-condicionado', 'Cerveja gelada', 'Sinuca', 'Estacionamento', 'TV'],
  paymentMethods: ['Dinheiro', 'Pix', 'Cartão'],
  workHours: [
    { day: 'Segunda a sexta', open: '08:00', close: '19:00' },
    { day: 'Sábado', open: '08:00', close: '17:00' },
    { day: 'Domingo', open: 'Fechado', close: 'Fechado' },
  ],
};

export const seedServices: Service[] = [
  { id: 'svc-1', name: 'Corte Social', price: 35, durationMin: 30, category: 'Cabelo', color: '#2f9bff' , description: 'Corte Social', duration: 30 },
  { id: 'svc-2', name: 'Corte Degradê', price: 40, durationMin: 40, category: 'Cabelo', color: '#34d399' , description: 'Corte Degradê', duration: 40 },
  { id: 'svc-3', name: 'Barba', price: 25, durationMin: 30, category: 'Barba', color: '#f59e0b' , description: 'Barba', duration: 30 },
  { id: 'svc-4', name: 'Corte + Barba', price: 55, durationMin: 60, category: 'Combo', color: '#a78bfa' , description: 'Corte + Barba', duration: 60 },
  { id: 'svc-5', name: 'Sobrancelha', price: 15, durationMin: 15, category: 'Estética', color: '#f472b6' , description: 'Sobrancelha', duration: 15 },
  { id: 'svc-6', name: 'Pigmentação', price: 20, durationMin: 20, category: 'Estética', color: '#22d3ee' , description: 'Pigmentação', duration: 20 },
  { id: 'svc-7', name: 'Hidratação', price: 30, durationMin: 45, category: 'Tratamento', color: '#fb7185' , description: 'Hidratação', duration: 45 },
  { id: 'svc-8', name: 'Combo Premium', price: 80, durationMin: 90, category: 'Combo', color: '#34d399' , description: 'Combo Premium', duration: 90 },
];

const weekHours = [
  { day: 'Segunda', start: '08:00', end: '19:00' },
  { day: 'Terça', start: '08:00', end: '19:00' },
  { day: 'Quarta', start: '08:00', end: '19:00' },
  { day: 'Quinta', start: '08:00', end: '19:00' },
  { day: 'Sexta', start: '08:00', end: '19:00' },
  { day: 'Sábado', start: '08:00', end: '17:00' },
];

export const seedProfessionals: Professional[] = [
  { id: 'pro-1', name: 'Carlos', phone: '(74) 98111-1111', photoInitials: 'CA', commissionPct: 50, serviceIds: ['svc-1', 'svc-2', 'svc-3', 'svc-4', 'svc-8'], permissions: ['agenda', 'caixa', 'estoque'], workHours: weekHours , commission: 50, services: ['svc-1', 'svc-2', 'svc-3', 'svc-4', 'svc-8'], workDays: ['Segunda','Terça','Quarta','Quinta','Sexta','Sábado'], workStart: '08:00', workEnd: '19:00' },
  { id: 'pro-2', name: 'João Paulo', phone: '(74) 98222-2222', photoInitials: 'JP', commissionPct: 45, serviceIds: ['svc-1', 'svc-2', 'svc-4', 'svc-5', 'svc-6'], permissions: ['agenda', 'caixa'], workHours: weekHours , commission: 45, services: ['svc-1', 'svc-2', 'svc-4', 'svc-5', 'svc-6'], workDays: ['Segunda','Terça','Quarta','Quinta','Sexta','Sábado'], workStart: '08:00', workEnd: '19:00' },
  { id: 'pro-3', name: 'Rafael', phone: '(74) 98333-3333', photoInitials: 'RA', commissionPct: 40, serviceIds: ['svc-2', 'svc-3', 'svc-4', 'svc-7', 'svc-8'], permissions: ['agenda'], workHours: weekHours , commission: 40, services: ['svc-2', 'svc-3', 'svc-4', 'svc-7', 'svc-8'], workDays: ['Segunda','Terça','Quarta','Quinta','Sexta','Sábado'], workStart: '08:00', workEnd: '19:00' },
  { id: 'pro-4', name: 'André', phone: '(74) 98444-4444', photoInitials: 'AN', commissionPct: 40, serviceIds: ['svc-1', 'svc-3', 'svc-5', 'svc-6', 'svc-7'], permissions: ['agenda'], workHours: weekHours , commission: 40, services: ['svc-1', 'svc-3', 'svc-5', 'svc-6', 'svc-7'], workDays: ['Segunda','Terça','Quarta','Quinta','Sexta','Sábado'], workStart: '08:00', workEnd: '19:00' },
];

export const seedClients: Client[] = [
  { id: 'cli-1', name: 'Marcos Silva', phone: '(74) 98801-0101', email: 'marcos@email.com', birthDate: '1990-03-12', notes: 'Prefere degradê baixo.', address: 'Rua das Flores, 120 — Centro, Irecê/BA' },
  { id: 'cli-2', name: 'Lucas Almeida', phone: '(74) 98801-0102', email: 'lucas@email.com', birthDate: '1995-07-25', notes: '', address: 'Av. Santos Dumont, 300 — Irecê/BA' },
  { id: 'cli-3', name: 'Pedro Santos', phone: '(74) 98801-0103', email: 'pedro@email.com', birthDate: '1988-11-02', notes: 'Cliente fiel, vem toda sexta.', address: 'Rua Bahia, 45 — Irecê/BA' },
  { id: 'cli-4', name: 'Thiago Rocha', phone: '(74) 98801-0104', email: 'thiago@email.com', birthDate: '1992-01-30', notes: '', address: 'Rua São José, 88 — Irecê/BA' },
  { id: 'cli-5', name: 'Bruno Carvalho', phone: '(74) 98801-0105', email: 'bruno@email.com', birthDate: '1998-05-18', notes: 'Alérgico a produto com álcool.', address: 'Av. Primeiro de Janeiro, 900 — Irecê/BA' },
  { id: 'cli-6', name: 'Gabriel Ferreira', phone: '(74) 98801-0106', email: 'gabriel@email.com', birthDate: '2001-09-09', notes: '', address: 'Rua do Comércio, 210 — Irecê/BA' },
  { id: 'cli-7', name: 'Rafael Mendes', phone: '(74) 98801-0107', email: 'rafael@email.com', birthDate: '1993-12-21', notes: '', address: 'Rua Nova, 55 — Irecê/BA' },
  { id: 'cli-8', name: 'Diego Oliveira', phone: '(74) 98801-0108', email: 'diego@email.com', birthDate: '1985-04-14', notes: 'Só corta com o Carlos.', address: 'Av. Getúlio Vargas, 640 — Irecê/BA' },
  { id: 'cli-9', name: 'Felipe Costa', phone: '(74) 98801-0109', email: 'felipe@email.com', birthDate: '1997-08-03', notes: '', address: 'Rua das Palmeiras, 77 — Irecê/BA' },
  { id: 'cli-10', name: 'Igor Nunes', phone: '(74) 98801-0110', email: 'igor@email.com', birthDate: '1991-02-27', notes: '', address: 'Rua Central, 33 — Irecê/BA' },
  { id: 'cli-11', name: 'Matheus Lima', phone: '(74) 98801-0111', email: 'matheus@email.com', birthDate: '1999-10-15', notes: '', address: 'Av. Brasil, 150 — Irecê/BA' },
  { id: 'cli-12', name: 'Vinícius Ramos', phone: '(74) 98801-0112', email: 'vinicius@email.com', birthDate: '1994-06-08', notes: '', address: 'Rua do Sol, 402 — Irecê/BA' },
];

export const seedAppointments: Appointment[] = [
  { id: 'apt-1', clientId: 'cli-1', serviceId: 'svc-2', professionalId: 'pro-1', date: isoDate(0), time: '09:00', status: 'agendado', price: 40 },
  { id: 'apt-2', clientId: 'cli-2', serviceId: 'svc-4', professionalId: 'pro-2', date: isoDate(0), time: '10:30', status: 'agendado', price: 55 },
  { id: 'apt-3', clientId: 'cli-3', serviceId: 'svc-1', professionalId: 'pro-1', date: isoDate(0), time: '14:00', status: 'agendado', price: 35 },
  { id: 'apt-4', clientId: 'cli-4', serviceId: 'svc-3', professionalId: 'pro-3', date: isoDate(1), time: '09:30', status: 'agendado', price: 25 },
  { id: 'apt-5', clientId: 'cli-5', serviceId: 'svc-8', professionalId: 'pro-1', date: isoDate(1), time: '15:00', status: 'agendado', price: 80 },
  { id: 'apt-6', clientId: 'cli-6', serviceId: 'svc-2', professionalId: 'pro-2', date: isoDate(2), time: '11:00', status: 'agendado', price: 40 },
  { id: 'apt-7', clientId: 'cli-7', serviceId: 'svc-4', professionalId: 'pro-3', date: isoDate(2), time: '16:00', status: 'agendado', price: 55 },
  { id: 'apt-8', clientId: 'cli-8', serviceId: 'svc-1', professionalId: 'pro-1', date: isoDate(3), time: '08:30', status: 'agendado', price: 35 },
  { id: 'apt-9', clientId: 'cli-9', serviceId: 'svc-7', professionalId: 'pro-4', date: isoDate(3), time: '13:00', status: 'agendado', price: 30 },
  { id: 'apt-10', clientId: 'cli-10', serviceId: 'svc-6', professionalId: 'pro-4', date: isoDate(4), time: '10:00', status: 'agendado', price: 20 },
  { id: 'apt-11', clientId: 'cli-11', serviceId: 'svc-2', professionalId: 'pro-2', date: isoDate(4), time: '17:00', status: 'agendado', price: 40 },
  { id: 'apt-12', clientId: 'cli-12', serviceId: 'svc-5', professionalId: 'pro-4', date: isoDate(5), time: '09:00', status: 'agendado', price: 15 },
  { id: 'apt-13', clientId: 'cli-1', serviceId: 'svc-4', professionalId: 'pro-3', date: isoDate(5), time: '11:30', status: 'agendado', price: 55 },
  { id: 'apt-14', clientId: 'cli-2', serviceId: 'svc-3', professionalId: 'pro-2', date: isoDate(-1), time: '15:00', status: 'concluido', price: 25 },
  { id: 'apt-15', clientId: 'cli-3', serviceId: 'svc-2', professionalId: 'pro-1', date: isoDate(-2), time: '10:00', status: 'encaixe', price: 40 },
];

export const seedProducts: Product[] = [
  { id: 'prd-1', name: 'Pomada Modeladora', price: 35, stock: 12, category: 'Cabelo' },
  { id: 'prd-2', name: 'Óleo para Barba', price: 28, stock: 9, category: 'Barba' },
  { id: 'prd-3', name: 'Shampoo Antiqueda', price: 32, stock: 15, category: 'Cabelo' },
  { id: 'prd-4', name: 'Balm para Barba', price: 25, stock: 7, category: 'Barba' },
  { id: 'prd-5', name: 'Cera Fosca', price: 30, stock: 10, category: 'Cabelo' },
  { id: 'prd-6', name: 'Pigmento para Barba', price: 22, stock: 6, category: 'Estética' },
  { id: 'prd-7', name: 'Loção Pós-Barba', price: 26, stock: 11, category: 'Barba' },
  { id: 'prd-8', name: 'Kit Navalha & Cia', price: 89, stock: 4, category: 'Kit' },
];

export const seedPackages: Package[] = [
  { id: 'pkg-1', name: 'Pacote Mensal Essencial', price: 120, sessions: 4, serviceIds: ['svc-1', 'svc-3'], description: '4 sessões de corte social + barba no mês. Válido por 30 dias.' , services: ['svc-1', 'svc-3'], originalPrice: 150, validDays: 30 },
  { id: 'pkg-2', name: 'Pacote Premium Mensal', price: 220, sessions: 4, serviceIds: ['svc-4', 'svc-7'], description: '4 sessões de corte + barba com hidratação. Válido por 30 dias.' , services: ['svc-4', 'svc-7'], originalPrice: 275, validDays: 30 },
];

export const seedLoyalty: LoyaltyPoint[] = [
  { id: 'loy-1', clientId: 'cli-1', points: 180, level: 'Ouro' },
  { id: 'loy-2', clientId: 'cli-2', points: 120, level: 'Prata' },
  { id: 'loy-3', clientId: 'cli-3', points: 240, level: 'Ouro' },
  { id: 'loy-4', clientId: 'cli-4', points: 60, level: 'Bronze' },
  { id: 'loy-5', clientId: 'cli-5', points: 90, level: 'Prata' },
  { id: 'loy-6', clientId: 'cli-8', points: 300, level: 'Diamante' },
];

export const seedFinancial: FinancialTx[] = [
  { id: 'fin-1', description: 'Corte Degradê — Marcos Silva', amount: 40, type: 'receita', date: isoDate(0), category: 'Serviços', paymentMethod: 'Pix', status: 'pago' },
  { id: 'fin-2', description: 'Corte + Barba — Lucas Almeida', amount: 55, type: 'receita', date: isoDate(0), category: 'Serviços', paymentMethod: 'Cartão', status: 'pago' },
  { id: 'fin-3', description: 'Venda Pomada Modeladora', amount: 35, type: 'receita', date: isoDate(-1), category: 'Produtos', paymentMethod: 'Dinheiro', status: 'pago' },
  { id: 'fin-4', description: 'Pacote Mensal Essencial', amount: 120, type: 'receita', date: isoDate(-1), category: 'Pacotes', paymentMethod: 'Pix', status: 'pago' },
  { id: 'fin-5', description: 'Barba — Pedro Santos', amount: 25, type: 'receita', date: isoDate(-2), category: 'Serviços', paymentMethod: 'Pix', status: 'pago' },
  { id: 'fin-6', description: 'Compra de lâminas e descartáveis', amount: 180, type: 'despesa', date: isoDate(-1), category: 'Estoque', paymentMethod: 'Pix', status: 'pago' },
  { id: 'fin-7', description: 'Aluguel do salão', amount: 1200, type: 'despesa', date: isoDate(-3), category: 'Fixo', paymentMethod: 'Pix', status: 'pago' },
  { id: 'fin-8', description: 'Conta de energia', amount: 210, type: 'despesa', date: isoDate(-2), category: 'Fixo', paymentMethod: 'Pix', status: 'pago' },
  { id: 'fin-9', description: 'Combo Premium — Bruno Carvalho', amount: 80, type: 'receita', date: isoDate(-3), category: 'Serviços', paymentMethod: 'Cartão', status: 'pago' },
  { id: 'fin-10', description: 'Comissão Carlos — semana', amount: 320, type: 'despesa', date: isoDate(0), category: 'Comissões', paymentMethod: 'Pix', status: 'pago' },
];

export const seedStock: StockItem[] = [
  { id: 'stk-1', name: 'Lâmina de barbear (cx. 100 un.)', quantity: 2, minQuantity: 5, unit: 'caixa', cost: 45 , min: 5, max: 20, price: 45 },
  { id: 'stk-2', name: 'Pomada Modeladora', quantity: 12, minQuantity: 4, unit: 'un.', cost: 18 , min: 4, max: 16, price: 18 },
  { id: 'stk-3', name: 'Óleo para Barba', quantity: 9, minQuantity: 4, unit: 'un.', cost: 14 , min: 4, max: 16, price: 14 },
  { id: 'stk-4', name: 'Toalha descartável (pct. 50 un.)', quantity: 1, minQuantity: 3, unit: 'pacote', cost: 22 , min: 3, max: 12, price: 22 },
  { id: 'stk-5', name: 'Shampoo Antiqueda', quantity: 15, minQuantity: 5, unit: 'un.', cost: 16 , min: 5, max: 20, price: 16 },
  { id: 'stk-6', name: 'Pigmento para Barba', quantity: 6, minQuantity: 3, unit: 'un.', cost: 11 , min: 3, max: 12, price: 11 },
  { id: 'stk-7', name: 'Álcool 70% (1L)', quantity: 8, minQuantity: 2, unit: 'un.', cost: 9 , min: 2, max: 8, price: 9 },
  { id: 'stk-8', name: 'Capa de corte', quantity: 10, minQuantity: 3, unit: 'un.', cost: 25 , min: 3, max: 12, price: 25 },
];

export const seedReviews: Review[] = [
  { id: 'rev-1', clientName: 'Marcos Silva', rating: 5, comment: 'Melhor degradê de Irecê, sem discussão. Atendimento impecável.', professionalId: 'pro-1', date: isoDate(-2) , clientId: 'cli-1' },
  { id: 'rev-2', clientName: 'Lucas Almeida', rating: 5, comment: 'Corte e barba no capricho, saí de lá renovado.', professionalId: 'pro-2', date: isoDate(-3) , clientId: 'cli-2' },
  { id: 'rev-3', clientName: 'Pedro Santos', rating: 4, comment: 'Muito bom, só achei a espera um pouco longa na sexta.', professionalId: 'pro-1', date: isoDate(-4) , clientId: 'cli-3' },
  { id: 'rev-4', clientName: 'Bruno Carvalho', rating: 5, comment: 'Combo premium vale cada centavo. Virei cliente fiel.', professionalId: 'pro-1', date: isoDate(-5) , clientId: 'cli-5' },
  { id: 'rev-5', clientName: 'Diego Oliveira', rating: 5, comment: 'O Carlos já sabe exatamente o corte que eu gosto.', professionalId: 'pro-1', date: isoDate(-6) , clientId: 'cli-8' },
  { id: 'rev-6', clientName: 'Felipe Costa', rating: 4, comment: 'Hidratação ótima, ambiente agradável e preço justo.', professionalId: 'pro-4', date: isoDate(-7) , clientId: 'cli-9' },
];

// ---- Persistência (modo demo) ----
// Cada coleção fica numa chave própria do localStorage: 'barber-demo-v2:<coleção>'.

const STORAGE_PREFIX = 'barber-demo-v2:';

interface StoreShape {
  services: Service[];
  professionals: Professional[];
  clients: Client[];
  appointments: Appointment[];
  products: Product[];
  packages: Package[];
  loyalty: LoyaltyPoint[];
  financial: FinancialTx[];
  stock: StockItem[];
  reviews: Review[];
}

/** Preenche os campos-alias usados pelo painel (description/duration, commission/services, min/max etc.). */
export function normalizeCollection(name: string, items: unknown[]): unknown[] {
  switch (name) {
    case 'services':
      return (items as Service[]).map((svc) => ({
        ...svc,
        name: svc.name ?? svc.description ?? '',
        description: svc.description ?? svc.name ?? '',
        durationMin: svc.durationMin ?? svc.duration ?? 30,
        duration: svc.duration ?? svc.durationMin ?? 30,
        category: svc.category ?? '',
        color: svc.color ?? '#2f9bff',
      }));
    case 'professionals':
      return (items as Professional[]).map((p) => {
        const workHours = p.workHours ?? [];
        return {
          ...p,
          phone: p.phone ?? '',
          photoInitials:
            p.photoInitials ??
            (p.name ?? '')
              .split(' ')
              .filter(Boolean)
              .slice(0, 2)
              .map((w) => w[0]!.toUpperCase())
              .join(''),
          commissionPct: p.commissionPct ?? p.commission ?? 0,
          commission: p.commission ?? p.commissionPct ?? 0,
          serviceIds: p.serviceIds ?? p.services ?? [],
          services: p.services ?? p.serviceIds ?? [],
          permissions: p.permissions ?? ['agenda'],
          workHours,
          workDays: p.workDays ?? workHours.map((h) => h.day),
          workStart: p.workStart ?? workHours[0]?.start ?? '08:00',
          workEnd: p.workEnd ?? workHours[0]?.end ?? '19:00',
        };
      });
    case 'financial':
      return (items as FinancialTx[]).map((f) => ({ ...f, status: f.status ?? 'pago' }));
    case 'stock':
      return (items as StockItem[]).map((i) => ({
        ...i,
        min: i.min ?? i.minQuantity ?? 0,
        minQuantity: i.minQuantity ?? i.min ?? 0,
        max: i.max ?? (i.minQuantity ?? 0) * 4,
        price: i.price ?? i.cost,
      }));
    case 'packages':
      return (items as Package[]).map((p) => ({
        ...p,
        services: p.services ?? p.serviceIds ?? [],
        serviceIds: p.serviceIds ?? p.services ?? [],
        originalPrice: p.originalPrice ?? Math.round(p.price * 1.25),
        validDays: p.validDays ?? 30,
      }));
    case 'reviews':
      return (items as Review[]).map((r) => ({ ...r, clientId: r.clientId ?? '' }));
    default:
      return items;
  }
}

function seedStore(): StoreShape {
  return {
    services: seedServices,
    professionals: seedProfessionals,
    clients: seedClients,
    appointments: seedAppointments,
    products: seedProducts,
    packages: seedPackages,
    loyalty: seedLoyalty,
    financial: seedFinancial,
    stock: seedStock,
    reviews: seedReviews,
  };
}

/** Lê uma coleção do modo demo (localStorage, ou os dados de exemplo). */
export function demoCollection(name: string): unknown[] {
  const seeds = seedStore() as unknown as Record<string, unknown[]>;
  let items: unknown[] = seeds[name] ?? [];
  if (typeof window !== 'undefined') {
    try {
      const raw = window.localStorage.getItem(STORAGE_PREFIX + name);
      if (raw) items = JSON.parse(raw) as unknown[];
    } catch {
      // armazenamento indisponível: segue com os dados de exemplo
    }
  }
  return normalizeCollection(name, items);
}

/** Grava uma coleção do modo demo. */
export function saveDemoCollection(name: string, items: unknown[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_PREFIX + name, JSON.stringify(items));
  } catch {
    // armazenamento cheio ou bloqueado: os dados seguem só em memória
  }
}

export function getServices(): Service[] {
  return demoCollection('services') as Service[];
}

export function getProfessionals(): Professional[] {
  return demoCollection('professionals') as Professional[];
}

export function getClients(): Client[] {
  return demoCollection('clients') as Client[];
}

export function getAppointments(): Appointment[] {
  return demoCollection('appointments') as Appointment[];
}

export function getProducts(): Product[] {
  return demoCollection('products') as Product[];
}

export function getFinancial(): FinancialTx[] {
  return demoCollection('financial') as FinancialTx[];
}

export function getStock(): StockItem[] {
  return demoCollection('stock') as StockItem[];
}

export function getPackages(): Package[] {
  return demoCollection('packages') as Package[];
}

export function getReviews(): Review[] {
  return demoCollection('reviews') as Review[];
}

export function getLoyalty(): LoyaltyPoint[] {
  return demoCollection('loyalty') as LoyaltyPoint[];
}

export function formatBRL(value: number): string {
  return (Number(value) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatDateBR(iso: string): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('pt-BR');
}

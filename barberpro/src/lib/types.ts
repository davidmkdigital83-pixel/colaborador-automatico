// Tipos do sistema de gestão para barbearias (BarberPro).

export interface Establishment {
  id: string;
  name: string;
  slug: string;
  city: string;
  state: string;
  address: string;
  phone: string;
  rating: number;
  reviewCount: number;
  description: string;
  coverColor: string;
  logoInitials: string;
  amenities: string[];
  paymentMethods: string[];
  workHours: { day: string; open: string; close: string }[];
}

export interface Service {
  id: string;
  name: string;
  /** Alias do painel: mesmo valor de `name`. */
  description: string;
  price: number;
  durationMin: number;
  /** Alias do painel: mesmo valor de `durationMin`. */
  duration: number;
  category: string;
  color: string;
}

export interface Professional {
  id: string;
  name: string;
  phone: string;
  photoInitials: string;
  commissionPct: number;
  /** Alias do painel: mesmo valor de `commissionPct`. */
  commission: number;
  serviceIds: string[];
  /** Alias do painel: mesmo valor de `serviceIds`. */
  services: string[];
  permissions: string[];
  workHours: { day: string; start: string; end: string }[];
  /** Aliases do painel, derivados de `workHours`. */
  workDays: string[];
  workStart: string;
  workEnd: string;
}

export interface Client {
  id: string;
  name: string;
  phone: string;
  email: string;
  birthDate: string;
  notes: string;
  address: string;
}

export type AppointmentStatus = 'agendado' | 'concluido' | 'cancelado' | 'encaixe';

export interface Appointment {
  id: string;
  clientId: string;
  serviceId: string;
  professionalId: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  status: AppointmentStatus;
  price: number;
  /** Marcado como encaixe (fora da grade normal). */
  encaixe?: boolean;
  notes?: string;
  /** Origem: criado pelo painel ou pelo cliente no agendamento online. */
  source?: 'painel' | 'online';
  /** Pago online (webhook do provedor de pagamento). */
  paid?: boolean;
  createdAt?: string;
}

export interface Product {
  id: string;
  name: string;
  price: number;
  stock: number;
  category: string;
}

export interface Package {
  id: string;
  name: string;
  price: number;
  /** Preço cheio (para mostrar o desconto). */
  originalPrice: number;
  sessions: number;
  validDays?: number;
  serviceIds: string[];
  /** Alias do painel: mesmo valor de `serviceIds`. */
  services: string[];
  description: string;
}

export interface LoyaltyPoint {
  id: string;
  clientId: string;
  points: number;
  level: string;
}

export type FinancialTxType = 'receita' | 'despesa';

export interface FinancialTx {
  id: string;
  description: string;
  amount: number;
  type: FinancialTxType;
  date: string; // YYYY-MM-DD
  category: string;
  paymentMethod: string;
  status: 'pago' | 'pendente';
  professionalId?: string;
}

export interface StockItem {
  id: string;
  name: string;
  quantity: number;
  minQuantity: number;
  /** Alias do painel: mesmo valor de `minQuantity`. */
  min: number;
  /** Estoque máximo de referência. */
  max: number;
  unit: string;
  cost: number;
  /** Alias do painel: mesmo valor de `cost`. */
  price?: number;
}

export interface Review {
  id: string;
  clientName: string;
  /** Id do cliente (derivado de `clientName` nos seeds). */
  clientId: string;
  rating: number; // 1-5
  comment: string;
  professionalId: string;
  serviceId?: string;
  date: string;
}

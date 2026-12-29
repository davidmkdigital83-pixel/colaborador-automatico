'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { ArrowRight, Cake, CalendarDays, Clock, Scissors, Users, Wallet } from 'lucide-react';
import type { Appointment, Client, FinancialTx, Professional, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import { brl, fmtDate, todayISO } from './utils';

export default function DashboardPage() {
  const today = todayISO();

  const appointments = useCollection<Appointment>('appointments')[0];
  const clients = useCollection<Client>('clients')[0];
  const financial = useCollection<FinancialTx>('financial')[0];
  const services = useCollection<Service>('services')[0];
  const professionals = useCollection<Professional>('professionals')[0];

  const serviceById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services]);
  const professionalById = useMemo(
    () => new Map(professionals.map((p) => [p.id, p])),
    [professionals],
  );
  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);

  const todaysAppointments = useMemo(
    () =>
      appointments
        .filter((a) => a.date === today)
        .sort((a, b) => a.time.localeCompare(b.time)),
    [appointments, today],
  );

  const upcoming = useMemo(
    () =>
      appointments
        .filter((a) => a.date >= today && a.status !== 'cancelado')
        .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
        .slice(0, 6),
    [appointments, today],
  );

  const faturamentoHoje = useMemo(
    () =>
      financial
        .filter((f) => f.type === 'receita' && f.status === 'pago' && f.date === today)
        .reduce((sum, f) => sum + f.amount, 0),
    [financial, today],
  );

  const atendimentosMes = useMemo(
    () =>
      appointments.filter(
        (a) => a.date.slice(0, 7) === today.slice(0, 7) && a.status === 'concluido',
      ).length,
    [appointments, today],
  );

  const aniversariantesHoje = useMemo(
    () => clients.filter((c) => c.birthDate && c.birthDate.slice(5) === today.slice(5)),
    [clients, today],
  );

  const statusTone: Record<string, 'green' | 'blue' | 'amber' | 'red' | 'gray'> = {
    agendado: 'blue',
    concluido: 'green',
    cancelado: 'red',
    encaixe: 'amber',
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Painel do gestor"
        subtitle={`Hoje é ${fmtDate(today)} — acompanhe o movimento da barbearia.`}
        actions={
          <Link
            href="/painel/agenda"
            className="inline-flex items-center gap-2 rounded-lg bg-[#2f9bff] px-4 py-2 text-sm font-semibold text-white hover:bg-[#1f8aee]"
          >
            <CalendarDays size={16} /> Novo agendamento
          </Link>
        }
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat
          label="Atendimentos hoje"
          value={String(todaysAppointments.length)}
          icon={<CalendarDays size={18} />}
        />
        <Stat
          label="Faturamento hoje"
          value={brl(faturamentoHoje)}
          icon={<Wallet size={18} />}
        />
        <Stat label="Clientes" value={String(clients.length)} icon={<Users size={18} />} />
        <Stat
          label="Atendimentos no mês"
          value={String(atendimentosMes)}
          icon={<Scissors size={18} />}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">Próximos agendamentos</h2>
            <Link
              href="/painel/agenda"
              className="inline-flex items-center gap-1 text-sm font-medium text-[#2f9bff] hover:underline"
            >
              Ver agenda <ArrowRight size={15} />
            </Link>
          </div>
          {upcoming.length === 0 ? (
            <EmptyState
              title="Nenhum agendamento próximo"
              description="Quando houver agendamentos futuros, eles aparecem aqui."
            />
          ) : (
            <ul className="divide-y divide-white/5">
              {upcoming.map((a) => {
                const client = clientById.get(a.clientId);
                const service = serviceById.get(a.serviceId);
                const professional = professionalById.get(a.professionalId);
                return (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                    <span
                      className="h-10 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: service?.color ?? '#2f9bff' }}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">
                        {client?.name ?? 'Cliente'} — {service?.description ?? 'Serviço'}
                      </p>
                      <p className="flex items-center gap-1 text-xs text-zinc-400">
                        <Clock size={12} />
                        {a.date === today ? 'Hoje' : fmtDate(a.date)} às {a.time}
                        {professional ? ` · ${professional.name}` : ''}
                      </p>
                    </div>
                    <Badge tone={statusTone[a.status] ?? 'gray'}>{a.status}</Badge>
                    {service && (
                      <span className="text-sm font-semibold text-[#34d399]">
                        {brl(service.price)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="mb-4 flex items-center gap-2 text-base font-semibold">
            <Cake size={18} className="text-[#2f9bff]" /> Aniversariantes do dia
          </h2>
          {aniversariantesHoje.length === 0 ? (
            <EmptyState
              title="Ninguém faz aniversário hoje"
              description="Veja a lista completa do mês na página de aniversariantes."
            />
          ) : (
            <ul className="space-y-3">
              {aniversariantesHoje.map((c) => (
                <li key={c.id} className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#2f9bff]/15 text-sm font-bold text-[#2f9bff]">
                    {c.name.charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{c.name}</p>
                    <p className="text-xs text-zinc-400">{c.phone}</p>
                  </div>
                  <Link
                    href="/painel/aniversariantes"
                    className="text-xs font-medium text-[#2f9bff] hover:underline"
                  >
                    Parabenizar
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link
            href="/painel/aniversariantes"
            className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-[#2f9bff] hover:underline"
          >
            Ver todos do mês <ArrowRight size={15} />
          </Link>
        </Card>
      </div>
    </div>
  );
}

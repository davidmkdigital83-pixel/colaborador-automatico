'use client';

import { useMemo, useState } from 'react';
import { Printer, Star } from 'lucide-react';
import type { Appointment, Client, Professional, Review, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import { brl, fmtDate } from '../utils';

const STAR_VALUES = [5, 4, 3, 2, 1];

export default function AvaliacoesPage() {
  const reviews = useCollection<Review>('reviews')[0];
  const clients = useCollection<Client>('clients')[0];
  const professionals = useCollection<Professional>('professionals')[0];
  const services = useCollection<Service>('services')[0];
  const appointments = useCollection<Appointment>('appointments')[0];

  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);
  const professionalById = useMemo(
    () => new Map(professionals.map((p) => [p.id, p])),
    [professionals],
  );
  const serviceById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services]);

  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [filterPro, setFilterPro] = useState('todos');

  const avg =
    reviews.length > 0
      ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length
      : 0;

  const distribution = useMemo(
    () =>
      STAR_VALUES.map((stars) => ({
        stars,
        count: reviews.filter((r) => r.rating === stars).length,
      })),
    [reviews],
  );

  const byProfessional = useMemo(
    () =>
      professionals.map((p) => {
        const list = reviews.filter((r) => r.professionalId === p.id);
        return {
          professional: p,
          count: list.length,
          avg: list.length > 0 ? list.reduce((s, r) => s + r.rating, 0) / list.length : 0,
        };
      }),
    [professionals, reviews],
  );

  const filteredReviews =
    filterPro === 'todos' ? reviews : reviews.filter((r) => r.professionalId === filterPro);

  const receipt = useMemo(() => {
    if (!receiptId) return null;
    const appt = appointments.find((a) => a.id === receiptId);
    if (!appt) return null;
    const review = reviews.find(
      (r) => r.clientId === appt.clientId && r.professionalId === appt.professionalId,
    );
    return { appt, review };
  }, [receiptId, appointments, reviews]);

  const renderStars = (rating: number, size = 15) => (
    <span className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          size={size}
          className={n <= Math.round(rating) ? 'fill-amber-400 text-amber-400' : 'text-zinc-600'}
        />
      ))}
    </span>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Avaliações"
        subtitle="Pesquisa de satisfação por estrelas, avaliação por profissional e comprovante de atendimento."
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Avaliação média" value={reviews.length ? `${avg.toFixed(1)} / 5` : '—'} icon={<Star size={18} />} />
        <Stat label="Total de avaliações" value={String(reviews.length)} />
        <Stat label="Atendimentos avaliados" value={`${reviews.length} de ${appointments.filter((a) => a.status === 'concluido').length} concluídos`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Distribuição das notas</h2>
          {reviews.length === 0 ? (
            <EmptyState title="Sem avaliações ainda" description="As avaliações dos clientes aparecem aqui." />
          ) : (
            <ul className="space-y-3">
              {distribution.map(({ stars, count }) => {
                const pct = Math.round((count / reviews.length) * 100);
                return (
                  <li key={stars} className="flex items-center gap-3 text-sm">
                    <span className="w-12 shrink-0 font-medium">{stars} ★</span>
                    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-white/10">
                      <div className="h-full rounded-full bg-amber-400" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="w-14 shrink-0 text-right text-zinc-400">
                      {count} ({pct}%)
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          <h3 className="mb-3 mt-6 text-sm font-semibold">Avaliação por profissional</h3>
          <ul className="space-y-3">
            {byProfessional.map((r) => (
              <li key={r.professional.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium">{r.professional.name}</span>
                <span className="flex items-center gap-2">
                  {r.count > 0 ? renderStars(r.avg) : <span className="text-zinc-500">Sem avaliações</span>}
                  <strong>{r.count > 0 ? r.avg.toFixed(1) : '—'}</strong>
                  <span className="text-zinc-400">({r.count})</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Avaliações dos clientes</h2>
            <select
              value={filterPro}
              onChange={(e) => setFilterPro(e.target.value)}
              className="w-auto rounded-lg border border-white/10 bg-[#0f0f14] px-3 py-2 text-sm outline-none focus:border-[#2f9bff]"
            >
              <option value="todos">Todos os profissionais</option>
              {professionals.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          {filteredReviews.length === 0 ? (
            <EmptyState title="Nenhuma avaliação" description="Ajuste o filtro de profissional." />
          ) : (
            <ul className="space-y-3">
              {filteredReviews.map((r) => (
                <li key={r.id} className="rounded-lg bg-[#0f0f14] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold">
                      {clientById.get(r.clientId)?.name ?? 'Cliente'}
                      <span className="block text-xs font-normal text-zinc-400">
                        {professionalById.get(r.professionalId)?.name ?? ''} · {fmtDate(r.date)}
                        {r.serviceId ? ` · ${serviceById.get(r.serviceId)?.description ?? ''}` : ''}
                      </span>
                    </p>
                    {renderStars(r.rating)}
                  </div>
                  {r.comment && <p className="mt-2 text-sm text-zinc-300">“{r.comment}”</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <h2 className="mb-4 text-base font-semibold">Imprimir comprovante de atendimento</h2>
        <p className="mb-3 text-sm text-zinc-400">
          Escolha um atendimento concluído para gerar o comprovante e imprimir.
        </p>
        <div className="flex flex-wrap gap-2">
          {appointments
            .filter((a) => a.status === 'concluido')
            .slice(0, 12)
            .map((a) => (
              <button
                key={a.id}
                onClick={() => setReceiptId(a.id)}
                className={`rounded-full px-3 py-1.5 text-xs font-medium ${receiptId === a.id ? 'bg-[#2f9bff] text-white' : 'bg-white/5 text-zinc-300'}`}
              >
                {fmtDate(a.date)} · {clientById.get(a.clientId)?.name ?? 'Cliente'}
              </button>
            ))}
        </div>

        {receipt && (
          <div className="mt-6 rounded-lg border border-white/10 bg-white p-5 text-zinc-900">
            <div className="text-center">
              <p className="text-lg font-bold">Barbearia</p>
              <p className="text-xs text-zinc-500">Comprovante de atendimento</p>
            </div>
            <hr className="my-3 border-zinc-200" />
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between"><dt className="text-zinc-500">Cliente</dt><dd className="font-medium">{clientById.get(receipt.appt.clientId)?.name}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">Serviço</dt><dd className="font-medium">{serviceById.get(receipt.appt.serviceId)?.description}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">Profissional</dt><dd className="font-medium">{professionalById.get(receipt.appt.professionalId)?.name}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">Data / Hora</dt><dd className="font-medium">{fmtDate(receipt.appt.date)} às {receipt.appt.time}</dd></div>
              <div className="flex justify-between"><dt className="text-zinc-500">Valor</dt><dd className="font-bold">{brl(serviceById.get(receipt.appt.serviceId)?.price ?? 0)}</dd></div>
              {receipt.review && (
                <div className="flex justify-between"><dt className="text-zinc-500">Avaliação</dt><dd className="font-medium">{receipt.review.rating} de 5 estrelas</dd></div>
              )}
            </dl>
            <hr className="my-3 border-zinc-200" />
            <p className="text-center text-xs text-zinc-500">Obrigado pela preferência!</p>
            <button
              onClick={() => window.print()}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white"
            >
              <Printer size={15} /> Imprimir comprovante
            </button>
          </div>
        )}
        {!receipt && (
          <p className="mt-4 text-sm text-zinc-500">
            <Badge tone="gray">Nenhum atendimento selecionado</Badge>
          </p>
        )}
      </Card>
    </div>
  );
}

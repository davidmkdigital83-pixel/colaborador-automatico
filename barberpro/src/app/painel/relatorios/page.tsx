'use client';

import { useMemo, useState } from 'react';
import type { Appointment, Client, FinancialTx, Product, Professional, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Card, PageHeader, Stat } from '@/components/ui';
import { brl, inputCls, todayISO } from '../utils';

export default function RelatoriosPage() {
  const appointments = useCollection<Appointment>('appointments')[0];
  const clients = useCollection<Client>('clients')[0];
  const financial = useCollection<FinancialTx>('financial')[0];
  const products = useCollection<Product>('products')[0];
  const professionals = useCollection<Professional>('professionals')[0];
  const services = useCollection<Service>('services')[0];
  const [month, setMonth] = useState(todayISO().slice(0, 7));

  const serviceById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services]);

  const monthAppts = useMemo(
    () => appointments.filter((a) => a.date.slice(0, 7) === month),
    [appointments, month],
  );
  const concluidos = monthAppts.filter((a) => a.status === 'concluido').length;
  const cancelados = monthAppts.filter((a) => a.status === 'cancelado').length;
  const taxa = monthAppts.length > 0 ? Math.round((concluidos / monthAppts.length) * 100) : 0;

  const monthFin = useMemo(
    () => financial.filter((f) => f.date.slice(0, 7) === month),
    [financial, month],
  );
  const receitas = monthFin.filter((f) => f.type === 'receita').reduce((s, f) => s + f.amount, 0);
  const despesas = monthFin.filter((f) => f.type === 'despesa').reduce((s, f) => s + f.amount, 0);

  const byProfessional = useMemo(
    () =>
      professionals.map((p) => {
        const list = monthAppts.filter((a) => a.professionalId === p.id);
        const receita = list
          .filter((a) => a.status === 'concluido')
          .reduce((s, a) => s + (serviceById.get(a.serviceId)?.price ?? 0), 0);
        return { professional: p, total: list.length, concluidos: list.filter((a) => a.status === 'concluido').length, receita };
      }),
    [professionals, monthAppts, serviceById],
  );
  const maxReceita = Math.max(1, ...byProfessional.map((r) => r.receita));

  const byService = useMemo(() => {
    const map = new Map<string, { count: number; receita: number }>();
    monthAppts
      .filter((a) => a.status === 'concluido')
      .forEach((a) => {
        const cur = map.get(a.serviceId) ?? { count: 0, receita: 0 };
        cur.count += 1;
        cur.receita += serviceById.get(a.serviceId)?.price ?? 0;
        map.set(a.serviceId, cur);
      });
    return Array.from(map.entries())
      .map(([id, v]) => ({ service: serviceById.get(id), ...v }))
      .sort((a, b) => b.count - a.count);
  }, [monthAppts, serviceById]);

  const lastSixMonths = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    return Array.from({ length: 6 }, (_, i) => {
      const dt = new Date(y, m - 1 - (5 - i), 1);
      const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const rec = financial
        .filter((f) => f.type === 'receita' && f.date.slice(0, 7) === key)
        .reduce((s, f) => s + f.amount, 0);
      const des = financial
        .filter((f) => f.type === 'despesa' && f.date.slice(0, 7) === key)
        .reduce((s, f) => s + f.amount, 0);
      return {
        key,
        label: dt.toLocaleDateString('pt-BR', { month: 'short' }),
        receitas: rec,
        despesas: des,
      };
    });
  }, [month, financial]);
  const maxMonth = Math.max(1, ...lastSixMonths.map((r) => Math.max(r.receitas, r.despesas)));

  const birthdaysMonth = useMemo(
    () => clients.filter((c) => c.birthDate && Number(c.birthDate.slice(5, 7)) === Number(month.slice(5, 7))),
    [clients, month],
  );

  const productSummary = useMemo(
    () =>
      [...products]
        .map((p) => ({ ...p, stockValue: p.price * p.stock }))
        .sort((a, b) => b.stockValue - a.stockValue),
    [products],
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Relatórios"
        subtitle="Agendamentos, resumo de atendimentos, resumo financeiro e de produtos e aniversariantes."
      />

      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm text-zinc-400">Mês</label>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls + ' w-auto'} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Agendamentos no mês" value={String(monthAppts.length)} />
        <Stat label="Concluídos / Cancelados" value={`${concluidos} / ${cancelados}`} />
        <Stat label="Taxa de conclusão" value={`${taxa}%`} />
        <Stat label="Saldo financeiro" value={brl(receitas - despesas)} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Resumo de atendimentos por profissional</h2>
          {byProfessional.length === 0 ? (
            <p className="text-sm text-zinc-500">Sem profissionais cadastrados.</p>
          ) : (
            <ul className="space-y-4">
              {byProfessional.map((r) => (
                <li key={r.professional.id}>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium">{r.professional.name}</span>
                    <span className="text-zinc-400">
                      {r.concluidos}/{r.total} concluídos · {brl(r.receita)}
                    </span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-[#2f9bff]"
                      style={{ width: `${Math.round((r.receita / maxReceita) * 100)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mb-3 mt-6 text-sm font-semibold">Serviços mais realizados</h3>
          {byService.length === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum atendimento concluído neste mês.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-zinc-400">
                  <th className="py-2">Serviço</th>
                  <th className="py-2 text-center">Qtd.</th>
                  <th className="py-2 text-right">Receita</th>
                </tr>
              </thead>
              <tbody>
                {byService.map((r) => (
                  <tr key={r.service?.id ?? 'x'} className="border-t border-white/5">
                    <td className="py-2 font-medium">{r.service?.description ?? '—'}</td>
                    <td className="py-2 text-center">{r.count}</td>
                    <td className="py-2 text-right">{brl(r.receita)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Resumo financeiro — últimos 6 meses</h2>
          <ul className="space-y-4">
            {lastSixMonths.map((r) => (
              <li key={r.key}>
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium capitalize">{r.label}</span>
                  <span className="text-zinc-400">
                    <span className="text-[#34d399]">{brl(r.receitas)}</span>
                    {' / '}
                    <span className="text-red-300">{brl(r.despesas)}</span>
                  </span>
                </div>
                <div className="mt-1 space-y-1">
                  <div className="h-2 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-[#34d399]" style={{ width: `${Math.round((r.receitas / maxMonth) * 100)}%` }} />
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-red-400" style={{ width: `${Math.round((r.despesas / maxMonth) * 100)}%` }} />
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm">
            No mês selecionado: receitas <strong className="text-[#34d399]">{brl(receitas)}</strong>,
            despesas <strong className="text-red-300">{brl(despesas)}</strong>, saldo{' '}
            <strong>{brl(receitas - despesas)}</strong>.
          </p>

          <h3 className="mb-3 mt-6 text-sm font-semibold">Aniversariantes do mês ({birthdaysMonth.length})</h3>
          {birthdaysMonth.length === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum aniversariante neste mês.</p>
          ) : (
            <p className="text-sm text-zinc-300">{birthdaysMonth.map((c) => c.name).join(', ')}</p>
          )}
        </Card>
      </div>

      <Card>
        <h2 className="mb-4 text-base font-semibold">Resumo de produtos</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="text-left text-xs text-zinc-400">
                <th className="py-2">Produto</th>
                <th className="py-2 text-right">Preço</th>
                <th className="py-2 text-right">Estoque</th>
                <th className="py-2 text-right">Valor em estoque</th>
              </tr>
            </thead>
            <tbody>
              {productSummary.map((p) => (
                <tr key={p.id} className="border-t border-white/5">
                  <td className="py-2 font-medium">{p.name}</td>
                  <td className="py-2 text-right">{brl(p.price)}</td>
                  <td className="py-2 text-right">{p.stock} un.</td>
                  <td className="py-2 text-right font-semibold">{brl(p.stockValue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

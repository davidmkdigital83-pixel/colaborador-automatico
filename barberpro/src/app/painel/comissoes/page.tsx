'use client';

import { useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { Appointment, Professional, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Card, PageHeader, Stat } from '@/components/ui';
import { brl, btnGhost, btnPrimary, inputCls, labelCls, todayISO, uid } from '../utils';

type Vale = { id: string; professionalId: string; amount: number; date: string; reason: string };
type Desconto = { id: string; professionalId: string; amount: number; date: string; reason: string };

export default function ComissoesPage() {
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [vales, setVales] = useCollection<Vale>('vales');
  const [descontos, setDescontos] = useCollection<Desconto>('descontos');
  const [valeForm, setValeForm] = useState({ professionalId: '', amount: 0, reason: '' });
  const [descForm, setDescForm] = useState({ professionalId: '', amount: 0, reason: '' });
  const [notice, setNotice] = useState('');

  const professionals = useCollection<Professional>('professionals')[0];
  const services = useCollection<Service>('services')[0];
  const appointments = useCollection<Appointment>('appointments')[0];
  const serviceById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services]);

  const rows = useMemo(
    () =>
      professionals.map((p) => {
        const done = appointments.filter(
          (a) =>
            a.professionalId === p.id &&
            a.status === 'concluido' &&
            a.date.slice(0, 7) === month,
        );
        const base = done.reduce(
          (sum, a) => sum + ((serviceById.get(a.serviceId)?.price ?? 0) * p.commission) / 100,
          0,
        );
        const totalVales = vales
          .filter((v) => v.professionalId === p.id && v.date.slice(0, 7) === month)
          .reduce((s, v) => s + v.amount, 0);
        const totalDescontos = descontos
          .filter((d) => d.professionalId === p.id && d.date.slice(0, 7) === month)
          .reduce((s, d) => s + d.amount, 0);
        return {
          professional: p,
          atendimentos: done.length,
          base,
          totalVales,
          totalDescontos,
          aPagar: Math.max(0, base - totalVales - totalDescontos),
        };
      }),
    [professionals, appointments, serviceById, month, vales, descontos],
  );

  const totalPagar = rows.reduce((s, r) => s + r.aPagar, 0);
  const totalBase = rows.reduce((s, r) => s + r.base, 0);
  const totalValesMes = vales
    .filter((v) => v.date.slice(0, 7) === month)
    .reduce((s, v) => s + v.amount, 0);

  const addVale = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valeForm.professionalId || valeForm.amount <= 0) return;
    setVales((prev) => [...prev, { id: uid(), date: todayISO(), ...valeForm }]);
    setValeForm({ professionalId: '', amount: 0, reason: '' });
    setNotice('Vale/adiantamento registrado.');
  };

  const addDesconto = (e: React.FormEvent) => {
    e.preventDefault();
    if (!descForm.professionalId || descForm.amount <= 0) return;
    setDescontos((prev) => [...prev, { id: uid(), date: todayISO(), ...descForm }]);
    setDescForm({ professionalId: '', amount: 0, reason: '' });
    setNotice('Desconto registrado.');
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Comissões"
        subtitle="Comissão por profissional sobre atendimentos concluídos, com vales, adiantamentos e descontos."
      />
      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm text-zinc-400">Mês de referência</label>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls + ' w-auto'} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Comissões no mês" value={brl(totalBase)} />
        <Stat label="Vales / adiantamentos" value={brl(totalValesMes)} />
        <Stat label="Total a pagar" value={brl(totalPagar)} />
      </div>

      <Card>
        <h2 className="mb-4 text-base font-semibold">Comissões por profissional</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="text-left text-xs text-zinc-400">
                <th className="py-2">Profissional</th>
                <th className="py-2 text-center">Atend.</th>
                <th className="py-2 text-center">Comissão %</th>
                <th className="py-2 text-right">Comissão bruta</th>
                <th className="py-2 text-right">Vales</th>
                <th className="py-2 text-right">Descontos</th>
                <th className="py-2 text-right">A pagar</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.professional.id} className="border-t border-white/5">
                  <td className="py-3 font-medium">{r.professional.name}</td>
                  <td className="py-3 text-center">{r.atendimentos}</td>
                  <td className="py-3 text-center">{r.professional.commission}%</td>
                  <td className="py-3 text-right">{brl(r.base)}</td>
                  <td className="py-3 text-right text-amber-300">− {brl(r.totalVales)}</td>
                  <td className="py-3 text-right text-red-300">− {brl(r.totalDescontos)}</td>
                  <td className="py-3 text-right font-bold text-[#34d399]">{brl(r.aPagar)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-zinc-500">
          A comissão é calculada sobre o valor do serviço de cada atendimento concluído no mês.
        </p>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Vales e adiantamentos</h2>
          <form onSubmit={addVale} className="space-y-3">
            <div>
              <label className={labelCls}>Profissional *</label>
              <select value={valeForm.professionalId} onChange={(e) => setValeForm({ ...valeForm, professionalId: e.target.value })} className={inputCls}>
                <option value="">Selecione</option>
                {professionals.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Valor (R$) *</label>
                <input type="number" min="0" step="0.01" value={valeForm.amount || ''} onChange={(e) => setValeForm({ ...valeForm, amount: Number(e.target.value) })} className={inputCls} placeholder="0,00" />
              </div>
              <div>
                <label className={labelCls}>Motivo</label>
                <input value={valeForm.reason} onChange={(e) => setValeForm({ ...valeForm, reason: e.target.value })} className={inputCls} placeholder="Ex.: Adiantamento" />
              </div>
            </div>
            <button type="submit" className={btnPrimary}><Plus size={16} /> Registrar vale</button>
          </form>
          <ul className="mt-4 space-y-2">
            {vales.map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-2 rounded-lg bg-[#0f0f14] p-3 text-sm">
                <span>
                  <strong>{professionals.find((p) => p.id === v.professionalId)?.name}</strong> — {brl(v.amount)}
                  {v.reason && <span className="text-zinc-400"> · {v.reason}</span>}
                </span>
                <button onClick={() => setVales((prev) => prev.filter((x) => x.id !== v.id))} className="rounded-lg p-1 text-zinc-400 hover:bg-white/10" aria-label="Remover vale">
                  <X size={15} />
                </button>
              </li>
            ))}
            {vales.length === 0 && <li className="text-sm text-zinc-500">Nenhum vale registrado.</li>}
          </ul>
        </Card>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Descontos</h2>
          <form onSubmit={addDesconto} className="space-y-3">
            <div>
              <label className={labelCls}>Profissional *</label>
              <select value={descForm.professionalId} onChange={(e) => setDescForm({ ...descForm, professionalId: e.target.value })} className={inputCls}>
                <option value="">Selecione</option>
                {professionals.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Valor (R$) *</label>
                <input type="number" min="0" step="0.01" value={descForm.amount || ''} onChange={(e) => setDescForm({ ...descForm, amount: Number(e.target.value) })} className={inputCls} placeholder="0,00" />
              </div>
              <div>
                <label className={labelCls}>Motivo</label>
                <input value={descForm.reason} onChange={(e) => setDescForm({ ...descForm, reason: e.target.value })} className={inputCls} placeholder="Ex.: Falta, material" />
              </div>
            </div>
            <button type="submit" className={btnPrimary}><Plus size={16} /> Registrar desconto</button>
          </form>
          <ul className="mt-4 space-y-2">
            {descontos.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 rounded-lg bg-[#0f0f14] p-3 text-sm">
                <span>
                  <strong>{professionals.find((p) => p.id === d.professionalId)?.name}</strong> — {brl(d.amount)}
                  {d.reason && <span className="text-zinc-400"> · {d.reason}</span>}
                </span>
                <button onClick={() => setDescontos((prev) => prev.filter((x) => x.id !== d.id))} className="rounded-lg p-1 text-zinc-400 hover:bg-white/10" aria-label="Remover desconto">
                  <X size={15} />
                </button>
              </li>
            ))}
            {descontos.length === 0 && <li className="text-sm text-zinc-500">Nenhum desconto registrado.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}

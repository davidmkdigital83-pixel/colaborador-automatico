'use client';

import { useEffect, useMemo, useState } from 'react';
import { Plus, Search, Trash2, X } from 'lucide-react';
import type { FinancialTx, Professional } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import { brl, btnDanger, btnGhost, btnPrimary, fmtDate, inputCls, labelCls, todayISO, uid } from '../utils';

type FormState = Omit<FinancialTx, 'id'>;

const EMPTY: FormState = {
  description: '',
  type: 'receita',
  amount: 0,
  date: todayISO(),
  category: '',
  paymentMethod: 'Pix',
  professionalId: '',
  status: 'pago',
};

export default function FinanceiroPage() {
  const [txs, setTxs] = useCollection<FinancialTx>('financial');
  const [typeFilter, setTypeFilter] = useState<'todas' | 'receita' | 'despesa'>('todas');
  const [statusFilter, setStatusFilter] = useState<'todos' | 'pago' | 'pendente'>('todos');
  const [search, setSearch] = useState('');
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [form, setForm] = useState<FormState>(EMPTY);
  const [showForm, setShowForm] = useState(false);
  const [payStatus, setPayStatus] = useState<{ configured: boolean; provider: string } | null>(null);

  // Status do pagamento online (Mercado Pago / Asaas) — só leitura, sem segredos.
  useEffect(() => {
    fetch('/api/payments/checkout')
      .then((r) => r.json())
      .then((d) => setPayStatus(d))
      .catch(() => setPayStatus(null));
  }, []);

  const professionals = useCollection<Professional>('professionals')[0];
  const professionalById = useMemo(
    () => new Map(professionals.map((p) => [p.id, p])),
    [professionals],
  );

  const monthTxs = useMemo(() => txs.filter((t) => t.date.slice(0, 7) === month), [txs, month]);

  const receitas = useMemo(
    () => monthTxs.filter((t) => t.type === 'receita').reduce((s, t) => s + t.amount, 0),
    [monthTxs],
  );
  const despesas = useMemo(
    () => monthTxs.filter((t) => t.type === 'despesa').reduce((s, t) => s + t.amount, 0),
    [monthTxs],
  );
  const aReceber = useMemo(
    () =>
      txs
        .filter((t) => t.type === 'receita' && t.status === 'pendente')
        .reduce((s, t) => s + t.amount, 0),
    [txs],
  );
  const aPagar = useMemo(
    () =>
      txs
        .filter((t) => t.type === 'despesa' && t.status === 'pendente')
        .reduce((s, t) => s + t.amount, 0),
    [txs],
  );

  const filtered = useMemo(
    () =>
      [...txs]
        .sort((a, b) => b.date.localeCompare(a.date))
        .filter((t) => {
          const okType = typeFilter === 'todas' || t.type === typeFilter;
          const okStatus = statusFilter === 'todos' || t.status === statusFilter;
          const q = search.toLowerCase();
          const okSearch =
            !q ||
            t.description.toLowerCase().includes(q) ||
            (t.category ?? '').toLowerCase().includes(q);
          return okType && okStatus && okSearch;
        }),
    [txs, typeFilter, statusFilter, search],
  );

  const byProfessional = useMemo(() => {
    const map = new Map<string, { receita: number; despesa: number }>();
    monthTxs.forEach((t) => {
      if (!t.professionalId) return;
      const cur = map.get(t.professionalId) ?? { receita: 0, despesa: 0 };
      if (t.type === 'receita') cur.receita += t.amount;
      else cur.despesa += t.amount;
      map.set(t.professionalId, cur);
    });
    return Array.from(map.entries()).map(([id, v]) => ({
      professional: professionalById.get(id),
      ...v,
    }));
  }, [monthTxs, professionalById]);

  const dailyFlow = useMemo(() => {
    const map = new Map<string, { receita: number; despesa: number }>();
    monthTxs.forEach((t) => {
      const cur = map.get(t.date) ?? { receita: 0, despesa: 0 };
      if (t.type === 'receita') cur.receita += t.amount;
      else cur.despesa += t.amount;
      map.set(t.date, cur);
    });
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-10);
  }, [monthTxs]);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.description.trim() || form.amount <= 0) return;
    setTxs((prev) => [...prev, { id: uid(), ...form }]);
    setForm({ ...EMPTY, date: todayISO() });
    setShowForm(false);
  };

  const toggleStatus = (id: string) =>
    setTxs((prev) =>
      prev.map((t) => (t.id === id ? { ...t, status: t.status === 'pago' ? 'pendente' : 'pago' } : t)),
    );

  const remove = (id: string) => {
    if (window.confirm('Excluir este lançamento?')) {
      setTxs((prev) => prev.filter((t) => t.id !== id));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Financeiro"
        subtitle="Contas a pagar e a receber, fluxo de caixa diário e mensal e por profissional."
        actions={
          <button onClick={() => setShowForm((v) => !v)} className={btnPrimary}>
            <Plus size={16} /> Novo lançamento
          </button>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm text-zinc-400">Mês</label>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className={inputCls + ' w-auto'} />
      </div>

      {payStatus && (
        <p
          className={`rounded-lg border px-4 py-2 text-sm ${
            payStatus.configured
              ? 'border-[#34d399]/30 bg-[#34d399]/10 text-[#34d399]'
              : 'border-amber-400/30 bg-amber-400/10 text-amber-200'
          }`}
        >
          {payStatus.configured
            ? `Pagamento online ativo (${payStatus.provider === 'asaas' ? 'Asaas' : 'Mercado Pago'}) — os checkouts de planos e agendamentos usam o provedor configurado.`
            : 'Pagamento online não configurado — configure as variáveis do Mercado Pago ou do Asaas no .env.local (veja .env.example) para receber por Pix e cartão.'}
        </p>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Receitas no mês" value={brl(receitas)} />
        <Stat label="Despesas no mês" value={brl(despesas)} />
        <Stat label="Saldo no mês" value={brl(receitas - despesas)} />
        <Stat label="A receber / A pagar" value={`${brl(aReceber)} / ${brl(aPagar)}`} />
      </div>

      {showForm && (
        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">Novo lançamento</h2>
            <button onClick={() => setShowForm(false)} className="rounded-lg p-1 text-zinc-400 hover:bg-white/10" aria-label="Fechar">
              <X size={18} />
            </button>
          </div>
          <form onSubmit={save} className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-2">
              <label className={labelCls}>Descrição *</label>
              <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className={inputCls} placeholder="Ex.: Corte social — João" required />
            </div>
            <div>
              <label className={labelCls}>Valor (R$) *</label>
              <input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })} className={inputCls} required />
            </div>
            <div>
              <label className={labelCls}>Tipo</label>
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as 'receita' | 'despesa' })} className={inputCls}>
                <option value="receita">Receita (a receber)</option>
                <option value="despesa">Despesa (a pagar)</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Data</label>
              <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Status</label>
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as 'pago' | 'pendente' })} className={inputCls}>
                <option value="pago">Pago / Recebido</option>
                <option value="pendente">Pendente</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Categoria</label>
              <input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className={inputCls} placeholder="Ex.: Serviços, Aluguel, Produtos" />
            </div>
            <div>
              <label className={labelCls}>Profissional (opcional)</label>
              <select value={form.professionalId ?? ''} onChange={(e) => setForm({ ...form, professionalId: e.target.value || undefined })} className={inputCls}>
                <option value="">Nenhum</option>
                {professionals.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div className="flex gap-2 md:col-span-3">
              <button type="submit" className={btnPrimary}>Salvar lançamento</button>
              <button type="button" onClick={() => setShowForm(false)} className={btnGhost}>Cancelar</button>
            </div>
          </form>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Fluxo de caixa por profissional — mês</h2>
          {byProfessional.length === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum lançamento vinculado a profissional neste mês.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-zinc-400">
                  <th className="py-2">Profissional</th>
                  <th className="py-2 text-right">Receitas</th>
                  <th className="py-2 text-right">Despesas</th>
                  <th className="py-2 text-right">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {byProfessional.map((row) => (
                  <tr key={row.professional?.id ?? 'x'} className="border-t border-white/5">
                    <td className="py-2 font-medium">{row.professional?.name ?? '—'}</td>
                    <td className="py-2 text-right text-[#34d399]">{brl(row.receita)}</td>
                    <td className="py-2 text-right text-red-300">{brl(row.despesa)}</td>
                    <td className="py-2 text-right font-semibold">{brl(row.receita - row.despesa)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h3 className="mb-2 mt-6 text-sm font-semibold">Fluxo diário (últimos dias do mês)</h3>
          {dailyFlow.length === 0 ? (
            <p className="text-sm text-zinc-500">Sem movimento neste mês.</p>
          ) : (
            <ul className="space-y-2">
              {dailyFlow.map(([d, v]) => (
                <li key={d} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-zinc-400">{fmtDate(d)}</span>
                  <span className="text-[#34d399]">+ {brl(v.receita)}</span>
                  <span className="text-red-300">− {brl(v.despesa)}</span>
                  <strong>{brl(v.receita - v.despesa)}</strong>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Lançamentos</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)} className={inputCls + ' w-auto'}>
              <option value="todas">Receitas e despesas</option>
              <option value="receita">Só receitas</option>
              <option value="despesa">Só despesas</option>
            </select>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)} className={inputCls + ' w-auto'}>
              <option value="todos">Todos os status</option>
              <option value="pago">Pago / Recebido</option>
              <option value="pendente">Pendente</option>
            </select>
            <div className="relative min-w-[180px] flex-1">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar..." className={inputCls + ' pl-9'} />
            </div>
          </div>
          {filtered.length === 0 ? (
            <EmptyState title="Nenhum lançamento" description="Ajuste os filtros ou crie um novo lançamento." />
          ) : (
            <ul className="divide-y divide-white/5">
              {filtered.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${t.type === 'receita' ? 'bg-[#34d399]' : 'bg-red-400'}`} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{t.description}</p>
                    <p className="text-xs text-zinc-400">
                      {fmtDate(t.date)} · {t.category || 'Sem categoria'}
                      {t.professionalId ? ` · ${professionalById.get(t.professionalId)?.name ?? ''}` : ''}
                    </p>
                  </div>
                  <span className={`font-semibold ${t.type === 'receita' ? 'text-[#34d399]' : 'text-red-300'}`}>
                    {t.type === 'receita' ? '+' : '−'} {brl(t.amount)}
                  </span>
                  <Badge tone={t.status === 'pago' ? 'green' : 'amber'}>{t.status}</Badge>
                  <button onClick={() => toggleStatus(t.id)} className="text-xs font-medium text-[#2f9bff] hover:underline">
                    {t.status === 'pago' ? 'Voltar p/ pendente' : 'Dar baixa'}
                  </button>
                  <button onClick={() => remove(t.id)} className="rounded-lg p-1 text-red-300 hover:bg-white/10" aria-label="Excluir">
                    <Trash2 size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

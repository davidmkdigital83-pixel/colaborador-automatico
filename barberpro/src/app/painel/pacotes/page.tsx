'use client';

import { useMemo, useState } from 'react';
import { Package as PackageIcon, Plus, Trash2 } from 'lucide-react';
import type { Client, FinancialTx, Package, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { brl, btnGhost, btnPrimary, fmtDate, inputCls, labelCls, todayISO, uid } from '../utils';

type Sale = {
  id: string;
  packageId: string;
  clientId: string;
  sessionsUsed: number;
  sessionsTotal: number;
  purchaseDate: string;
};

export default function PacotesPage() {
  const [packages, setPackages] = useCollection<Package>('packages');
  const setFinancial = useCollection<FinancialTx>('financial')[1];
  const [pkgForm, setPkgForm] = useState({
    name: '',
    description: '',
    price: 0,
    originalPrice: 0,
    sessions: 4,
    validDays: 30,
    services: [] as string[],
  });

  const createPackage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pkgForm.name.trim() || pkgForm.price <= 0 || pkgForm.sessions <= 0) {
      setNotice('Informe nome, valor e número de sessões do pacote.');
      return;
    }
    setPackages((prev) => [
      ...prev,
      {
        id: uid(),
        name: pkgForm.name.trim(),
        description: pkgForm.description.trim(),
        price: pkgForm.price,
        originalPrice: pkgForm.originalPrice || pkgForm.price,
        sessions: pkgForm.sessions,
        validDays: pkgForm.validDays || undefined,
        serviceIds: pkgForm.services,
        services: pkgForm.services,
      },
    ]);
    setNotice(`Pacote ${pkgForm.name} criado.`);
    setPkgForm({ name: '', description: '', price: 0, originalPrice: 0, sessions: 4, validDays: 30, services: [] });
  };

  const removePackage = (id: string) => {
    if (window.confirm('Excluir este pacote? As vendas já feitas continuam registradas.')) {
      setPackages((prev) => prev.filter((p) => p.id !== id));
    }
  };
  const clients = useCollection<Client>('clients')[0];
  const services = useCollection<Service>('services')[0];
  const serviceById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services]);

  const [sales, setSales] = useCollection<Sale>('package_sales');
  const [sellForm, setSellForm] = useState({ packageId: '', clientId: '' });
  const [notice, setNotice] = useState('');

  const sell = (e: React.FormEvent) => {
    e.preventDefault();
    const pkg = packages.find((p) => p.id === sellForm.packageId);
    if (!pkg || !sellForm.clientId) return;
    setSales((prev) => [
      ...prev,
      {
        id: uid(),
        packageId: pkg.id,
        clientId: sellForm.clientId,
        sessionsUsed: 0,
        sessionsTotal: pkg.sessions,
        purchaseDate: todayISO(),
      },
    ]);
    const clientName = clients.find((c) => c.id === sellForm.clientId)?.name ?? 'Cliente';
    setFinancial((prev) => [
      ...prev,
      {
        id: uid(),
        description: `${pkg.name} — ${clientName}`,
        amount: pkg.price,
        type: 'receita',
        date: todayISO(),
        category: 'Pacotes',
        paymentMethod: 'A definir',
        status: 'pago',
      },
    ]);
    setNotice(`Pacote ${pkg.name} vendido para ${clients.find((c) => c.id === sellForm.clientId)?.name}.`);
    setSellForm({ packageId: '', clientId: '' });
  };

  const consume = (saleId: string) =>
    setSales((prev) =>
      prev.map((s) =>
        s.id === saleId && s.sessionsUsed < s.sessionsTotal
          ? { ...s, sessionsUsed: s.sessionsUsed + 1 }
          : s,
      ),
    );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pacotes"
        subtitle="Pacotes de serviços e produtos com desconto e controle de consumo por cliente."
      />
      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      {packages.length === 0 ? (
        <EmptyState title="Nenhum pacote cadastrado" description="Crie o primeiro pacote no formulário abaixo." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {packages.map((pkg: Package) => {
            const discount =
              pkg.originalPrice > 0
                ? Math.round((1 - pkg.price / pkg.originalPrice) * 100)
                : 0;
            return (
              <Card key={pkg.id}>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-base font-semibold">
                    <PackageIcon size={17} className="shrink-0 text-[#2f9bff]" /> {pkg.name}
                  </h3>
                  <div className="flex items-center gap-2">
                    {discount > 0 && <Badge tone="green">−{discount}%</Badge>}
                    <button onClick={() => removePackage(pkg.id)} className="text-zinc-500 hover:text-red-300" aria-label={`Excluir ${pkg.name}`}>
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
                {pkg.description && <p className="mt-2 text-sm text-zinc-400">{pkg.description}</p>}
                <ul className="mt-3 space-y-1 text-sm">
                  {(pkg.services ?? []).map((sid) => (
                    <li key={sid} className="text-zinc-300">
                      • {serviceById.get(sid)?.description ?? sid}
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-sm text-zinc-400">
                  {pkg.sessions} {pkg.sessions === 1 ? 'sessão' : 'sessões'}
                  {pkg.validDays ? ` · válido por ${pkg.validDays} dias` : ''}
                </p>
                <p className="mt-2">
                  {pkg.originalPrice > pkg.price && (
                    <span className="mr-2 text-sm text-zinc-500 line-through">{brl(pkg.originalPrice)}</span>
                  )}
                  <span className="text-2xl font-bold text-[#34d399]">{brl(pkg.price)}</span>
                </p>
              </Card>
            );
          })}
        </div>
      )}

      <Card>
        <h2 className="mb-4 text-base font-semibold">Novo pacote</h2>
        <form onSubmit={createPackage} className="grid gap-3 md:grid-cols-2">
          <div>
            <label className={labelCls}>Nome *</label>
            <input value={pkgForm.name} onChange={(e) => setPkgForm({ ...pkgForm, name: e.target.value })} className={inputCls} placeholder="Ex.: Pacote mensal corte + barba" />
          </div>
          <div>
            <label className={labelCls}>Descrição</label>
            <input value={pkgForm.description} onChange={(e) => setPkgForm({ ...pkgForm, description: e.target.value })} className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Valor do pacote (R$) *</label>
              <input type="number" min={0} step="0.01" value={pkgForm.price || ''} onChange={(e) => setPkgForm({ ...pkgForm, price: Number(e.target.value) })} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Valor cheio (R$)</label>
              <input type="number" min={0} step="0.01" value={pkgForm.originalPrice || ''} onChange={(e) => setPkgForm({ ...pkgForm, originalPrice: Number(e.target.value) })} className={inputCls} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Sessões *</label>
              <input type="number" min={1} value={pkgForm.sessions} onChange={(e) => setPkgForm({ ...pkgForm, sessions: Number(e.target.value) })} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Validade (dias)</label>
              <input type="number" min={0} value={pkgForm.validDays} onChange={(e) => setPkgForm({ ...pkgForm, validDays: Number(e.target.value) })} className={inputCls} />
            </div>
          </div>
          <div className="md:col-span-2">
            <label className={labelCls}>Serviços incluídos</label>
            <div className="flex flex-wrap gap-2">
              {services.map((s) => {
                const on = pkgForm.services.includes(s.id);
                return (
                  <button
                    type="button"
                    key={s.id}
                    onClick={() =>
                      setPkgForm({
                        ...pkgForm,
                        services: on ? pkgForm.services.filter((x) => x !== s.id) : [...pkgForm.services, s.id],
                      })
                    }
                    className={`rounded-full border px-3 py-1 text-xs ${on ? 'border-[#2f9bff] bg-[#2f9bff]/20 text-white' : 'border-white/10 text-zinc-400'}`}
                  >
                    {s.description}
                  </button>
                );
              })}
              {services.length === 0 && <span className="text-xs text-zinc-500">Cadastre serviços primeiro.</span>}
            </div>
          </div>
          <div className="md:col-span-2">
            <button type="submit" className={btnPrimary}><Plus size={16} /> Criar pacote</button>
          </div>
        </form>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Vender pacote para cliente</h2>
          <form onSubmit={sell} className="space-y-3">
            <div>
              <label className={labelCls}>Pacote *</label>
              <select value={sellForm.packageId} onChange={(e) => setSellForm({ ...sellForm, packageId: e.target.value })} className={inputCls}>
                <option value="">Selecione o pacote</option>
                {packages.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} — {brl(p.price)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Cliente *</label>
              <select value={sellForm.clientId} onChange={(e) => setSellForm({ ...sellForm, clientId: e.target.value })} className={inputCls}>
                <option value="">Selecione o cliente</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <button type="submit" className={btnPrimary}><Plus size={16} /> Vender pacote</button>
          </form>
        </Card>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Consumo por cliente</h2>
          {sales.length === 0 ? (
            <p className="text-sm text-zinc-500">Nenhum pacote vendido ainda.</p>
          ) : (
            <ul className="space-y-3">
              {sales.map((sale) => {
                const pkg = packages.find((p) => p.id === sale.packageId);
                const client = clients.find((c) => c.id === sale.clientId);
                const done = sale.sessionsUsed >= sale.sessionsTotal;
                const pct = Math.round((sale.sessionsUsed / sale.sessionsTotal) * 100);
                return (
                  <li key={sale.id} className="rounded-lg bg-[#0f0f14] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold">{client?.name} — {pkg?.name}</p>
                        <p className="text-xs text-zinc-400">
                          Comprado em {fmtDate(sale.purchaseDate)} · {sale.sessionsUsed}/{sale.sessionsTotal} sessões usadas
                        </p>
                      </div>
                      {done ? (
                        <Badge tone="gray">Concluído</Badge>
                      ) : (
                        <button onClick={() => consume(sale.id)} className={btnGhost}>
                          Registrar uso
                        </button>
                      )}
                    </div>
                    <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
                      <div className="h-full rounded-full bg-[#2f9bff]" style={{ width: `${pct}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

'use client';

import { useMemo, useState } from 'react';
import { Plus, Receipt, Trash2, X } from 'lucide-react';
import type { Client, FinancialTx, Product, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import { brl, btnDanger, btnGhost, btnPrimary, fmtDate, inputCls, labelCls, todayISO, uid } from '../utils';

type ComandaItem = { id: string; ref?: string; name: string; price: number; qty: number; kind: 'serviço' | 'produto' };
type Comanda = {
  id: string;
  clientId: string;
  items: ComandaItem[];
  status: 'aberta' | 'fechada';
  createdAt: string;
  closedAt?: string;
  paymentMethod?: string;
};

export default function ComandasPage() {
  const [comandas, setComandas] = useCollection<Comanda>('comandas');
  const [selectedClientId, setSelectedClientId] = useState('');
  const [addItem, setAddItem] = useState({ ref: '', qty: 1 });
  const [paymentMethod, setPaymentMethod] = useState('Pix');
  const [notice, setNotice] = useState('');

  const clients = useCollection<Client>('clients')[0];
  const services = useCollection<Service>('services')[0];
  const [products, setProducts] = useCollection<Product>('products');
  const setFinancial = useCollection<FinancialTx>('financial')[1];

  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);

  const openComandas = comandas.filter((c) => c.status === 'aberta');
  const closedComandas = comandas.filter((c) => c.status === 'fechada');
  const openTotal = openComandas.reduce(
    (s, c) => s + c.items.reduce((a, i) => a + i.price * i.qty, 0),
    0,
  );
  const closedTotal = closedComandas.reduce(
    (s, c) => s + c.items.reduce((a, i) => a + i.price * i.qty, 0),
    0,
  );

  const catalog = useMemo(
    () => [
      ...services.map((s) => ({ ref: `s:${s.id}`, name: s.description, price: s.price, kind: 'serviço' as const })),
      ...products.map((p) => ({ ref: `p:${p.id}`, name: p.name, price: p.price, kind: 'produto' as const })),
    ],
    [services, products],
  );

  const openComanda = () => {
    if (!selectedClientId) return;
    if (openComandas.some((c) => c.clientId === selectedClientId)) {
      setNotice('Este cliente já tem uma comanda aberta.');
      return;
    }
    setComandas((prev) => [
      ...prev,
      { id: uid(), clientId: selectedClientId, items: [], status: 'aberta', createdAt: todayISO() },
    ]);
    setNotice(`Comanda aberta para ${clientById.get(selectedClientId)?.name}.`);
  };

  const addToComanda = (comandaId: string) => {
    const entry = catalog.find((c) => c.ref === addItem.ref);
    if (!entry) return;
    setComandas((prev) =>
      prev.map((c) =>
        c.id === comandaId
          ? {
              ...c,
              items: [
                ...c.items,
                { id: uid(), ref: entry.ref, name: entry.name, price: entry.price, qty: addItem.qty, kind: entry.kind },
              ],
            }
          : c,
      ),
    );
    setAddItem({ ref: '', qty: 1 });
  };

  const removeItem = (comandaId: string, itemId: string) =>
    setComandas((prev) =>
      prev.map((c) =>
        c.id === comandaId ? { ...c, items: c.items.filter((i) => i.id !== itemId) } : c,
      ),
    );

  const closeComanda = (comandaId: string) => {
    const comanda = comandas.find((c) => c.id === comandaId);
    if (!comanda || comanda.status !== 'aberta') return;
    if (comanda.items.length === 0) {
      setNotice('Adicione ao menos um item antes de fechar a comanda.');
      return;
    }
    const total = comanda.items.reduce((a, i) => a + i.price * i.qty, 0);
    const clientName = clientById.get(comanda.clientId)?.name ?? 'Cliente';
    // Lança a receita no financeiro.
    setFinancial((prev) => [
      ...prev,
      {
        id: uid(),
        description: `Comanda — ${clientName}`,
        amount: total,
        type: 'receita',
        date: todayISO(),
        category: comanda.items.every((i) => i.kind === 'produto') ? 'Produtos' : 'Serviços',
        paymentMethod,
        status: 'pago',
      },
    ]);
    // Baixa do estoque de produtos vendidos.
    const sold = new Map<string, number>();
    comanda.items
      .filter((i) => i.kind === 'produto' && i.ref?.startsWith('p:'))
      .forEach((i) => sold.set(i.ref!.slice(2), (sold.get(i.ref!.slice(2)) ?? 0) + i.qty));
    if (sold.size) {
      setProducts((prev) =>
        prev.map((p) => (sold.has(p.id) ? { ...p, stock: Math.max(0, p.stock - sold.get(p.id)!) } : p)),
      );
    }
    setComandas((prev) =>
      prev.map((c) =>
        c.id === comandaId
          ? { ...c, status: 'fechada', closedAt: todayISO(), paymentMethod }
          : c,
      ),
    );
    setNotice(`Comanda fechada: ${brl(total)} lançado no financeiro.`);
  };

  const deleteComanda = (id: string) => {
    if (window.confirm('Excluir esta comanda?')) {
      setComandas((prev) => prev.filter((c) => c.id !== id));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Comandas"
        subtitle="Comanda por cliente: registre o consumo de serviços e produtos e feche com a forma de pagamento."
      />
      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Comandas abertas" value={String(openComandas.length)} />
        <Stat label="Total em aberto" value={brl(openTotal)} />
        <Stat label="Total fechado (sessão)" value={brl(closedTotal)} />
      </div>

      <Card>
        <h2 className="mb-4 text-base font-semibold">Abrir comanda</h2>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[240px] flex-1">
            <label className={labelCls}>Cliente *</label>
            <select value={selectedClientId} onChange={(e) => setSelectedClientId(e.target.value)} className={inputCls}>
              <option value="">Selecione o cliente</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>{c.name} — {c.phone}</option>
              ))}
            </select>
          </div>
          <button onClick={openComanda} className={btnPrimary}>
            <Plus size={16} /> Abrir comanda
          </button>
        </div>
      </Card>

      {openComandas.length === 0 ? (
        <EmptyState
          title="Nenhuma comanda aberta"
          description="Abra uma comanda para um cliente e adicione o consumo."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {openComandas.map((comanda) => {
            const total = comanda.items.reduce((s, i) => s + i.price * i.qty, 0);
            const client = clientById.get(comanda.clientId);
            return (
              <Card key={comanda.id}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="flex items-center gap-2 text-base font-semibold">
                      <Receipt size={17} className="text-[#2f9bff]" /> {client?.name ?? 'Cliente'}
                    </h3>
                    <p className="text-xs text-zinc-400">Aberta em {fmtDate(comanda.createdAt)}</p>
                  </div>
                  <Badge tone="blue">Aberta</Badge>
                </div>

                <div className="mt-4 flex flex-wrap items-end gap-2">
                  <div className="min-w-[180px] flex-1">
                    <label className={labelCls}>Adicionar consumo</label>
                    <select value={addItem.ref} onChange={(e) => setAddItem({ ...addItem, ref: e.target.value })} className={inputCls}>
                      <option value="">Serviço ou produto</option>
                      {catalog.map((c) => (
                        <option key={c.ref} value={c.ref}>
                          {c.name} — {brl(c.price)} ({c.kind})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="w-20">
                    <label className={labelCls}>Qtd.</label>
                    <input type="number" min="1" value={addItem.qty} onChange={(e) => setAddItem({ ...addItem, qty: Number(e.target.value) })} className={inputCls} />
                  </div>
                  <button onClick={() => addToComanda(comanda.id)} className={btnGhost}>
                    <Plus size={15} /> Adicionar
                  </button>
                </div>

                {comanda.items.length === 0 ? (
                  <p className="mt-4 text-sm text-zinc-500">Nenhum consumo registrado ainda.</p>
                ) : (
                  <ul className="mt-4 divide-y divide-white/5">
                    {comanda.items.map((item) => (
                      <li key={item.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                        <span>
                          {item.qty}× {item.name}{' '}
                          <span className="text-xs text-zinc-500">({item.kind})</span>
                        </span>
                        <span className="flex items-center gap-2">
                          <strong>{brl(item.price * item.qty)}</strong>
                          <button onClick={() => removeItem(comanda.id, item.id)} className="rounded-lg p-1 text-red-300 hover:bg-white/10" aria-label="Remover item">
                            <Trash2 size={14} />
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
                  <span className="text-lg font-bold">Total: {brl(total)}</span>
                  <div className="flex items-center gap-2">
                    <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className={inputCls + ' w-auto'}>
                      <option>Pix</option>
                      <option>Cartão de crédito</option>
                      <option>Cartão de débito</option>
                      <option>Dinheiro</option>
                    </select>
                    <button onClick={() => closeComanda(comanda.id)} disabled={comanda.items.length === 0} className={btnPrimary}>
                      Fechar comanda
                    </button>
                    <button onClick={() => deleteComanda(comanda.id)} className={btnDanger}>
                      <X size={15} /> Excluir
                    </button>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {closedComandas.length > 0 && (
        <Card>
          <h2 className="mb-3 text-base font-semibold">Comandas fechadas</h2>
          <ul className="divide-y divide-white/5">
            {closedComandas.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  <strong>{clientById.get(c.clientId)?.name}</strong> · {c.items.length} {c.items.length === 1 ? 'item' : 'itens'} · {c.paymentMethod ?? ''} · {fmtDate(c.closedAt ?? c.createdAt)}
                </span>
                <strong className="text-[#34d399]">
                  {brl(c.items.reduce((s, i) => s + i.price * i.qty, 0))}
                </strong>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, Search, Trash2 } from 'lucide-react';
import type { StockItem } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import { btnPrimary, inputCls, labelCls, todayISO, uid } from '../utils';

type Movement = { id: string; itemId: string; type: 'entrada' | 'saida'; qty: number; date: string; reason: string };

export default function EstoquePage() {
  const [items, setItems] = useCollection<StockItem>('stock');
  const [search, setSearch] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [movements, setMovements] = useCollection<Movement>('movements');
  const [adj, setAdj] = useState({ itemId: '', type: 'entrada' as 'entrada' | 'saida', qty: 1, reason: '' });
  const [notice, setNotice] = useState('');
  const [newItem, setNewItem] = useState({ name: '', quantity: 0, min: 1, max: 10, unit: 'un.', cost: 0 });

  const createItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItem.name.trim()) return;
    setItems((prev) => [
      ...prev,
      {
        id: uid(),
        name: newItem.name.trim(),
        quantity: newItem.quantity,
        minQuantity: newItem.min,
        min: newItem.min,
        max: Math.max(newItem.max, newItem.min),
        unit: newItem.unit || 'un.',
        cost: newItem.cost,
        price: newItem.cost,
      },
    ]);
    setNotice(`Item ${newItem.name} cadastrado.`);
    setNewItem({ name: '', quantity: 0, min: 1, max: 10, unit: 'un.', cost: 0 });
  };

  const removeItem = (id: string) => {
    if (window.confirm('Excluir este item do estoque?')) {
      setItems((prev) => prev.filter((i) => i.id !== id));
    }
  };

  const recentMovements = useMemo(
    () => [...movements].sort((a, b) => b.date.localeCompare(a.date)),
    [movements],
  );

  const lowItems = useMemo(() => items.filter((i) => i.quantity <= i.min), [items]);
  const totalValue = useMemo(
    () => items.reduce((s, i) => s + i.quantity * (i.price ?? 0), 0),
    [items],
  );

  const filtered = items.filter((i) => {
    const q = search.toLowerCase();
    const okSearch = !q || i.name.toLowerCase().includes(q);
    const okLow = !onlyLow || i.quantity <= i.min;
    return okSearch && okLow;
  });

  const adjust = (e: React.FormEvent) => {
    e.preventDefault();
    if (!adj.itemId || adj.qty <= 0) return;
    const item = items.find((i) => i.id === adj.itemId);
    if (!item) return;
    if (adj.type === 'saida' && adj.qty > item.quantity) {
      setNotice('Quantidade de saída maior que o estoque atual.');
      return;
    }
    setItems((prev) =>
      prev.map((i) =>
        i.id === adj.itemId
          ? { ...i, quantity: i.quantity + (adj.type === 'entrada' ? adj.qty : -adj.qty) }
          : i,
      ),
    );
    setMovements((prev) => [
      { id: uid(), itemId: adj.itemId, type: adj.type, qty: adj.qty, date: todayISO(), reason: adj.reason },
      ...prev,
    ]);
    setNotice(
      `${adj.type === 'entrada' ? 'Entrada' : 'Saída'} de ${adj.qty} un. registrada para ${item.name}.`,
    );
    setAdj({ itemId: '', type: 'entrada', qty: 1, reason: '' });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Estoque"
        subtitle="Controle de itens com estoque mínimo e máximo, alertas de estoque baixo e movimentações."
      />

      {lowItems.length > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-300" />
          <div>
            <p className="text-sm font-semibold text-amber-200">
              Atenção: {lowItems.length} {lowItems.length === 1 ? 'item com' : 'itens com'} estoque baixo
            </p>
            <p className="text-sm text-amber-200/80">
              {lowItems.map((i) => i.name).join(', ')} — abaixo do mínimo. Considere repor.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Itens cadastrados" value={String(items.length)} />
        <Stat label="Itens com estoque baixo" value={String(lowItems.length)} />
        <Stat label="Valor em estoque" value={`R$ ${totalValue.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`} />
      </div>

      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="flex flex-wrap gap-3">
            <div className="relative min-w-[220px] flex-1">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar item..." className={inputCls + ' pl-9'} />
            </div>
            <label className="flex items-center gap-2 text-sm text-zinc-300">
              <input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} className="h-4 w-4 accent-[#2f9bff]" />
              Só estoque baixo
            </label>
          </div>

          {filtered.length === 0 ? (
            <EmptyState title="Nenhum item encontrado" description="Ajuste a busca ou os filtros." />
          ) : (
            <div className="space-y-3">
              {filtered.map((item) => {
                const pct = item.max > 0 ? Math.min(100, Math.round((item.quantity / item.max) * 100)) : 0;
                const low = item.quantity <= item.min;
                return (
                  <Card key={item.id}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="font-semibold">{item.name}</h3>
                        <p className="text-xs text-zinc-400">
                          Mín.: {item.min} · Máx.: {item.max} {item.unit ? `· ${item.unit}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-bold">
                          {item.quantity} <span className="text-xs font-normal text-zinc-400">{item.unit ?? 'un.'}</span>
                        </span>
                        {low ? <Badge tone="red">Estoque baixo</Badge> : <Badge tone="green">OK</Badge>}
                        <button onClick={() => removeItem(item.id)} className="text-zinc-500 hover:text-red-300" aria-label={`Excluir ${item.name}`}>
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10">
                      <div
                        className={`h-full rounded-full ${low ? 'bg-red-400' : 'bg-[#34d399]'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>

        <div className="space-y-6">
          <Card>
            <h2 className="mb-4 text-base font-semibold">Novo item</h2>
            <form onSubmit={createItem} className="space-y-3">
              <div>
                <label className={labelCls}>Nome *</label>
                <input value={newItem.name} onChange={(e) => setNewItem({ ...newItem, name: e.target.value })} className={inputCls} placeholder="Ex.: Lâmina descartável" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Quantidade atual</label>
                  <input type="number" min={0} value={newItem.quantity} onChange={(e) => setNewItem({ ...newItem, quantity: Number(e.target.value) })} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Unidade</label>
                  <input value={newItem.unit} onChange={(e) => setNewItem({ ...newItem, unit: e.target.value })} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Mínimo</label>
                  <input type="number" min={0} value={newItem.min} onChange={(e) => setNewItem({ ...newItem, min: Number(e.target.value) })} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Máximo</label>
                  <input type="number" min={0} value={newItem.max} onChange={(e) => setNewItem({ ...newItem, max: Number(e.target.value) })} className={inputCls} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Custo unitário (R$)</label>
                <input type="number" min={0} step="0.01" value={newItem.cost || ''} onChange={(e) => setNewItem({ ...newItem, cost: Number(e.target.value) })} className={inputCls} />
              </div>
              <button type="submit" className={btnPrimary}>Cadastrar item</button>
            </form>
          </Card>

          <Card>
            <h2 className="mb-4 text-base font-semibold">Ajuste de estoque</h2>
            <form onSubmit={adjust} className="space-y-3">
              <div>
                <label className={labelCls}>Item *</label>
                <select value={adj.itemId} onChange={(e) => setAdj({ ...adj, itemId: e.target.value })} className={inputCls}>
                  <option value="">Selecione o item</option>
                  {items.map((i) => (
                    <option key={i.id} value={i.id}>{i.name} (atual: {i.quantity})</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Tipo</label>
                  <select value={adj.type} onChange={(e) => setAdj({ ...adj, type: e.target.value as 'entrada' | 'saida' })} className={inputCls}>
                    <option value="entrada">Entrada</option>
                    <option value="saida">Saída</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Quantidade *</label>
                  <input type="number" min="1" value={adj.qty} onChange={(e) => setAdj({ ...adj, qty: Number(e.target.value) })} className={inputCls} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Motivo</label>
                <input value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} className={inputCls} placeholder="Ex.: Compra, uso no atendimento, perda" />
              </div>
              <button type="submit" className={btnPrimary}>Registrar movimentação</button>
            </form>
          </Card>

          <Card>
            <h2 className="mb-3 text-base font-semibold">Últimas movimentações</h2>
            {movements.length === 0 ? (
              <p className="text-sm text-zinc-500">Nenhuma movimentação registrada.</p>
            ) : (
              <ul className="space-y-2">
                {recentMovements.slice(0, 8).map((m) => (
                  <li key={m.id} className="flex items-start gap-2 text-sm">
                    {m.type === 'entrada' ? (
                      <ArrowUpRight size={15} className="mt-0.5 shrink-0 text-[#34d399]" />
                    ) : (
                      <ArrowDownLeft size={15} className="mt-0.5 shrink-0 text-red-300" />
                    )}
                    <span>
                      <strong>{m.type === 'entrada' ? '+' : '−'}{m.qty}</strong> ·{' '}
                      {items.find((i) => i.id === m.itemId)?.name ?? 'Item'}
                      {m.reason && <span className="text-zinc-400"> — {m.reason}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

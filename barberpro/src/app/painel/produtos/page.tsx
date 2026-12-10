'use client';

import { useState } from 'react';
import { Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { Product } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { brl, btnDanger, btnGhost, btnPrimary, inputCls, labelCls, uid } from '../utils';

type FormState = Omit<Product, 'id'>;

const EMPTY: FormState = { name: '', price: 0, stock: 0, category: '' };

export default function ProdutosPage() {
  const [products, setProducts] = useCollection<Product>('products');
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [showForm, setShowForm] = useState(false);

  const filtered = products.filter((p) => {
    const q = search.toLowerCase();
    return !q || p.name.toLowerCase().includes(q) || (p.category ?? '').toLowerCase().includes(q);
  });

  const openNew = () => {
    setEditingId(null);
    setForm(EMPTY);
    setShowForm(true);
  };

  const openEdit = (p: Product) => {
    setEditingId(p.id);
    setForm({ name: p.name, price: p.price, stock: p.stock, category: p.category ?? '' });
    setShowForm(true);
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    if (editingId) {
      setProducts((prev) => prev.map((p) => (p.id === editingId ? { ...p, ...form } : p)));
    } else {
      setProducts((prev) => [...prev, { id: uid(), ...form }]);
    }
    setShowForm(false);
  };

  const remove = (id: string) => {
    if (window.confirm('Excluir este produto?')) {
      setProducts((prev) => prev.filter((p) => p.id !== id));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Produtos"
        subtitle="Produtos à venda na barbearia, com preço e controle de estoque."
        actions={
          <button onClick={openNew} className={btnPrimary}>
            <Plus size={16} /> Novo produto
          </button>
        }
      />

      <div className="relative max-w-md">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nome ou categoria..."
          className={inputCls + ' pl-9'}
        />
      </div>

      {showForm && (
        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">{editingId ? 'Editar produto' : 'Novo produto'}</h2>
            <button onClick={() => setShowForm(false)} className="rounded-lg p-1 text-zinc-400 hover:bg-white/10" aria-label="Fechar">
              <X size={18} />
            </button>
          </div>
          <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
            <div className="md:col-span-2">
              <label className={labelCls}>Nome *</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} placeholder="Ex.: Pomada modeladora" required />
            </div>
            <div>
              <label className={labelCls}>Preço (R$) *</label>
              <input type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: Number(e.target.value) })} className={inputCls} required />
            </div>
            <div>
              <label className={labelCls}>Estoque (un.) *</label>
              <input type="number" min="0" value={form.stock} onChange={(e) => setForm({ ...form, stock: Number(e.target.value) })} className={inputCls} required />
            </div>
            <div className="md:col-span-2">
              <label className={labelCls}>Categoria</label>
              <input value={form.category ?? ''} onChange={(e) => setForm({ ...form, category: e.target.value })} className={inputCls} placeholder="Ex.: Finalização, Barba, Cabelo" />
            </div>
            <div className="flex gap-2 md:col-span-2">
              <button type="submit" className={btnPrimary}>Salvar produto</button>
              <button type="button" onClick={() => setShowForm(false)} className={btnGhost}>Cancelar</button>
            </div>
          </form>
        </Card>
      )}

      {filtered.length === 0 ? (
        <EmptyState title="Nenhum produto encontrado" description="Ajuste a busca ou cadastre um novo produto." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((p) => (
            <Card key={p.id}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-base font-semibold">{p.name}</h3>
                {p.category && <Badge tone="blue">{p.category}</Badge>}
              </div>
              <p className="mt-2 text-2xl font-bold text-[#34d399]">{brl(p.price)}</p>
              <p className="mt-1 text-sm text-zinc-400">
                Estoque: <strong className={p.stock <= 5 ? 'text-red-300' : 'text-zinc-200'}>{p.stock} un.</strong>
                {p.stock <= 5 && <Badge tone="red">Baixo</Badge>}
              </p>
              <div className="mt-4 flex gap-2">
                <button onClick={() => openEdit(p)} className={btnGhost}>
                  <Pencil size={14} /> Editar
                </button>
                <button onClick={() => remove(p.id)} className={btnDanger}>
                  <Trash2 size={14} /> Excluir
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

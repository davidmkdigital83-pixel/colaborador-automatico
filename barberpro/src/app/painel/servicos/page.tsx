'use client';

import { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { brl, btnDanger, btnGhost, btnPrimary, inputCls, labelCls, uid } from '../utils';

const EMPTY: Omit<Service, 'id'> = {
  name: '',
  description: '',
  price: 0,
  durationMin: 30,
  duration: 30,
  category: '',
  color: '#2f9bff',
};

const CATEGORY_COLORS = ['#2f9bff', '#34d399', '#f59e0b', '#ef4444', '#a78bfa', '#ec4899', '#22d3ee'];

export default function ServicosPage() {
  const [services, setServices] = useCollection<Service>('services');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('todas');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [showForm, setShowForm] = useState(false);

  const categories = useMemo(
    () => Array.from(new Set(services.map((s) => s.category).filter(Boolean))),
    [services],
  );

  const filtered = services.filter((s) => {
    const q = search.toLowerCase();
    const okSearch =
      !q || s.description.toLowerCase().includes(q) || s.category.toLowerCase().includes(q);
    const okCat = categoryFilter === 'todas' || s.category === categoryFilter;
    return okSearch && okCat;
  });

  const openNew = () => {
    setEditingId(null);
    setForm(EMPTY);
    setShowForm(true);
  };

  const openEdit = (s: Service) => {
    setEditingId(s.id);
    setForm({
      name: s.name,
      description: s.description,
      price: s.price,
      durationMin: s.durationMin,
      duration: s.duration,
      category: s.category,
      color: s.color,
    });
    setShowForm(true);
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.description.trim()) return;
    const synced = { ...form, name: form.description, durationMin: form.duration };
    if (editingId) {
      setServices((prev) => prev.map((s) => (s.id === editingId ? { ...s, ...synced } : s)));
    } else {
      setServices((prev) => [...prev, { id: uid(), ...synced }]);
    }
    setShowForm(false);
  };

  const remove = (id: string) => {
    if (window.confirm('Excluir este serviço?')) {
      setServices((prev) => prev.filter((s) => s.id !== id));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Serviços"
        subtitle="Cadastre os serviços da barbearia com valor, duração, categoria e cor de identificação."
        actions={
          <button onClick={openNew} className={btnPrimary}>
            <Plus size={16} /> Novo serviço
          </button>
        }
      />

      <div className="flex flex-wrap gap-3">
        <div className="relative min-w-[240px] flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por descrição ou categoria..."
            className={inputCls + ' pl-9'}
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className={inputCls + ' w-auto'}
        >
          <option value="todas">Todas as categorias</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      </div>

      {showForm && (
        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">
              {editingId ? 'Editar serviço' : 'Novo serviço'}
            </h2>
            <button onClick={() => setShowForm(false)} className="rounded-lg p-1 text-zinc-400 hover:bg-white/10" aria-label="Fechar">
              <X size={18} />
            </button>
          </div>
          <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
            <div className="md:col-span-2">
              <label className={labelCls}>Descrição *</label>
              <input
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className={inputCls}
                placeholder="Ex.: Corte social + barba"
                required
              />
            </div>
            <div>
              <label className={labelCls}>Valor (R$) *</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: Number(e.target.value) })}
                className={inputCls}
                required
              />
            </div>
            <div>
              <label className={labelCls}>Duração (minutos) *</label>
              <input
                type="number"
                min="5"
                step="5"
                value={form.duration}
                onChange={(e) => setForm({ ...form, duration: Number(e.target.value) })}
                className={inputCls}
                required
              />
            </div>
            <div>
              <label className={labelCls}>Categoria</label>
              <input
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className={inputCls}
                placeholder="Ex.: Corte, Barba, Combo"
                list="categorias-servicos"
              />
              <datalist id="categorias-servicos">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div>
              <label className={labelCls}>Cor de identificação</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.color}
                  onChange={(e) => setForm({ ...form, color: e.target.value })}
                  className="h-10 w-12 cursor-pointer rounded-lg border border-white/10 bg-transparent"
                />
                <div className="flex gap-1.5">
                  {CATEGORY_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setForm({ ...form, color: c })}
                      className={`h-6 w-6 rounded-full border-2 ${form.color === c ? 'border-white' : 'border-transparent'}`}
                      style={{ backgroundColor: c }}
                      aria-label={`Cor ${c}`}
                    />
                  ))}
                </div>
              </div>
            </div>
            <div className="flex gap-2 md:col-span-2">
              <button type="submit" className={btnPrimary}>Salvar serviço</button>
              <button type="button" onClick={() => setShowForm(false)} className={btnGhost}>Cancelar</button>
            </div>
          </form>
        </Card>
      )}

      {filtered.length === 0 ? (
        <EmptyState
          title="Nenhum serviço encontrado"
          description="Ajuste a busca ou cadastre um novo serviço."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((s) => (
            <Card key={s.id} className="!p-0 overflow-hidden">
              <div className="h-2 w-full" style={{ backgroundColor: s.color }} />
              <div className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-base font-semibold">{s.description}</h3>
                  <Badge tone="blue">{s.category || 'Geral'}</Badge>
                </div>
                <p className="mt-2 text-2xl font-bold text-[#34d399]">{brl(s.price)}</p>
                <p className="text-sm text-zinc-400">{s.duration} minutos</p>
                <div className="mt-4 flex gap-2">
                  <button onClick={() => openEdit(s)} className={btnGhost}>
                    <Pencil size={14} /> Editar
                  </button>
                  <button onClick={() => remove(s.id)} className={btnDanger}>
                    <Trash2 size={14} /> Excluir
                  </button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

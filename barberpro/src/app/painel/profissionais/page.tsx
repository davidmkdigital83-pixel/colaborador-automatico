'use client';

import { useMemo, useState } from 'react';
import { Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { Professional, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { btnDanger, btnGhost, btnPrimary, initials, inputCls, labelCls, uid } from '../utils';

const DAYS = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'];
const PERMISSIONS = ['Agenda', 'Financeiro', 'Estoque', 'Relatórios', 'Configurações'];

type FormState = Omit<Professional, 'id'>;

const EMPTY: FormState = {
  name: '',
  phone: '',
  photoInitials: '',
  commission: 40,
  commissionPct: 40,
  services: [],
  serviceIds: [],
  permissions: ['Agenda'],
  workDays: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'],
  workStart: '08:00',
  workEnd: '19:00',
  workHours: [
    { day: 'Segunda', start: '08:00', end: '19:00' },
    { day: 'Terça', start: '08:00', end: '19:00' },
    { day: 'Quarta', start: '08:00', end: '19:00' },
    { day: 'Quinta', start: '08:00', end: '19:00' },
    { day: 'Sexta', start: '08:00', end: '19:00' },
    { day: 'Sábado', start: '08:00', end: '17:00' },
  ],
};

export default function ProfissionaisPage() {
  const [professionals, setProfessionals] = useCollection<Professional>('professionals');
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [showForm, setShowForm] = useState(false);

  const services = useCollection<Service>('services')[0];
  const serviceById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services]);

  const filtered = professionals.filter(
    (p) =>
      !search ||
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      p.phone.includes(search),
  );

  const toggle = (list: string[], value: string) =>
    list.includes(value) ? list.filter((v) => v !== value) : [...list, value];

  const openNew = () => {
    setEditingId(null);
    setForm(EMPTY);
    setShowForm(true);
  };

  const openEdit = (p: Professional) => {
    setEditingId(p.id);
    setForm({
      name: p.name,
      phone: p.phone,
      photoInitials: p.photoInitials,
      commission: p.commission,
      commissionPct: p.commissionPct,
      services: p.services ?? [],
      serviceIds: p.serviceIds ?? [],
      permissions: p.permissions ?? [],
      workDays: p.workDays ?? [],
      workStart: p.workStart ?? '08:00',
      workEnd: p.workEnd ?? '19:00',
      workHours: p.workHours ?? [],
    });
    setShowForm(true);
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    const synced: FormState = {
      ...form,
      photoInitials: form.photoInitials || initials(form.name),
      commissionPct: form.commission,
      serviceIds: form.services,
      workHours: form.workDays.map((day) => ({ day, start: form.workStart, end: form.workEnd })),
    };
    if (editingId) {
      setProfessionals((prev) => prev.map((p) => (p.id === editingId ? { ...p, ...synced } : p)));
    } else {
      setProfessionals((prev) => [...prev, { id: uid(), ...synced }]);
    }
    setShowForm(false);
  };

  const remove = (id: string) => {
    if (window.confirm('Excluir este profissional? Os agendamentos dele não serão apagados.')) {
      setProfessionals((prev) => prev.filter((p) => p.id !== id));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Profissionais"
        subtitle="Cadastre a equipe: comissão, serviços que executam, permissões e horários de trabalho."
        actions={
          <button onClick={openNew} className={btnPrimary}>
            <Plus size={16} /> Novo profissional
          </button>
        }
      />

      <div className="relative max-w-md">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nome ou telefone..."
          className={inputCls + ' pl-9'}
        />
      </div>

      {showForm && (
        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">
              {editingId ? 'Editar profissional' : 'Novo profissional'}
            </h2>
            <button onClick={() => setShowForm(false)} className="rounded-lg p-1 text-zinc-400 hover:bg-white/10" aria-label="Fechar">
              <X size={18} />
            </button>
          </div>
          <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls}>Nome *</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} placeholder="Nome do profissional" required />
            </div>
            <div>
              <label className={labelCls}>Telefone</label>
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={inputCls} placeholder="(00) 00000-0000" />
            </div>
            <div>
              <label className={labelCls}>Comissão (%)</label>
              <input type="number" min="0" max="100" value={form.commission} onChange={(e) => setForm({ ...form, commission: Number(e.target.value) })} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Horário de trabalho</label>
              <div className="flex items-center gap-2">
                <input type="time" value={form.workStart} onChange={(e) => setForm({ ...form, workStart: e.target.value })} className={inputCls} />
                <span className="text-zinc-500">às</span>
                <input type="time" value={form.workEnd} onChange={(e) => setForm({ ...form, workEnd: e.target.value })} className={inputCls} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Dias de trabalho</label>
              <div className="flex flex-wrap gap-2">
                {DAYS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setForm({ ...form, workDays: toggle(form.workDays, d) })}
                    className={`rounded-full px-3 py-1 text-xs font-medium ${form.workDays.includes(d) ? 'bg-[#2f9bff] text-white' : 'bg-white/5 text-zinc-400'}`}
                  >
                    {d.slice(0, 3)}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className={labelCls}>Permissões no painel</label>
              <div className="flex flex-wrap gap-2">
                {PERMISSIONS.map((perm) => (
                  <button
                    key={perm}
                    type="button"
                    onClick={() => setForm({ ...form, permissions: toggle(form.permissions, perm) })}
                    className={`rounded-full px-3 py-1 text-xs font-medium ${form.permissions.includes(perm) ? 'bg-[#34d399]/20 text-[#34d399]' : 'bg-white/5 text-zinc-400'}`}
                  >
                    {perm}
                  </button>
                ))}
              </div>
            </div>
            <div className="md:col-span-2">
              <label className={labelCls}>Serviços que executa</label>
              <div className="flex flex-wrap gap-2">
                {services.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setForm({ ...form, services: toggle(form.services, s.id) })}
                    className={`flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium ${form.services.includes(s.id) ? 'bg-[#2f9bff] text-white' : 'bg-white/5 text-zinc-400'}`}
                  >
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: s.color }} />
                    {s.description}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex gap-2 md:col-span-2">
              <button type="submit" className={btnPrimary}>Salvar profissional</button>
              <button type="button" onClick={() => setShowForm(false)} className={btnGhost}>Cancelar</button>
            </div>
          </form>
        </Card>
      )}

      {filtered.length === 0 ? (
        <EmptyState title="Nenhum profissional encontrado" description="Ajuste a busca ou cadastre um novo profissional." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((p) => (
            <Card key={p.id}>
              <div className="flex items-start gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#2f9bff] text-base font-bold text-white">
                  {initials(p.name)}
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-base font-semibold">{p.name}</h3>
                  <p className="text-sm text-zinc-400">{p.phone || 'Sem telefone'}</p>
                  <p className="mt-1 text-sm">
                    Comissão: <strong className="text-[#34d399]">{p.commission}%</strong>
                  </p>
                </div>
              </div>
              <p className="mt-3 text-xs text-zinc-400">
                {p.workDays?.join(', ') || 'Dias não definidos'}
                {p.workStart && p.workEnd ? ` · ${p.workStart} às ${p.workEnd}` : ''}
              </p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {(p.services ?? []).map((sid) => (
                  <Badge key={sid} tone="blue">
                    {serviceById.get(sid)?.description ?? sid}
                  </Badge>
                ))}
                {(p.services ?? []).length === 0 && <span className="text-xs text-zinc-500">Nenhum serviço vinculado</span>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {(p.permissions ?? []).map((perm) => (
                  <Badge key={perm} tone="gray">{perm}</Badge>
                ))}
              </div>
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

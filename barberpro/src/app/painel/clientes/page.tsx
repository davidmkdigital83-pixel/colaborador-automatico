'use client';

import { useMemo, useState } from 'react';
import { Cake, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { Appointment, Client } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { btnDanger, btnGhost, btnPrimary, fmtDate, fmtDayMonth, inputCls, labelCls, todayISO, uid } from '../utils';

type FormState = Omit<Client, 'id'>;

const EMPTY: FormState = {
  name: '',
  phone: '',
  email: '',
  birthDate: '',
  notes: '',
  address: '',
};

export default function ClientesPage() {
  const [clients, setClients] = useCollection<Client>('clients');
  const [search, setSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [showForm, setShowForm] = useState(false);

  const appointments = useCollection<Appointment>('appointments')[0];
  const visitsByClient = useMemo(() => {
    const map = new Map<string, number>();
    appointments.forEach((a) => map.set(a.clientId, (map.get(a.clientId) ?? 0) + 1));
    return map;
  }, [appointments]);

  const filtered = clients.filter((c) => {
    const q = search.toLowerCase();
    return (
      !q ||
      c.name.toLowerCase().includes(q) ||
      c.phone.includes(q) ||
      (c.email ?? '').toLowerCase().includes(q)
    );
  });

  const openNew = () => {
    setEditingId(null);
    setForm(EMPTY);
    setShowForm(true);
  };

  const openEdit = (c: Client) => {
    setEditingId(c.id);
    setForm({
      name: c.name,
      phone: c.phone,
      email: c.email ?? '',
      birthDate: c.birthDate ?? '',
      notes: c.notes ?? '',
      address: c.address ?? '',
    });
    setShowForm(true);
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.phone.trim()) return;
    if (editingId) {
      setClients((prev) => prev.map((c) => (c.id === editingId ? { ...c, ...form } : c)));
    } else {
      setClients((prev) => [...prev, { id: uid(), ...form }]);
    }
    setShowForm(false);
  };

  const remove = (id: string) => {
    if (window.confirm('Excluir este cliente?')) {
      setClients((prev) => prev.filter((c) => c.id !== id));
    }
  };

  const today = todayISO();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Clientes"
        subtitle="Cadastro completo dos clientes com contato, aniversário, observações e endereço."
        actions={
          <button onClick={openNew} className={btnPrimary}>
            <Plus size={16} /> Novo cliente
          </button>
        }
      />

      <div className="relative max-w-md">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar por nome, telefone ou e-mail..."
          className={inputCls + ' pl-9'}
        />
      </div>

      {showForm && (
        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">{editingId ? 'Editar cliente' : 'Novo cliente'}</h2>
            <button onClick={() => setShowForm(false)} className="rounded-lg p-1 text-zinc-400 hover:bg-white/10" aria-label="Fechar">
              <X size={18} />
            </button>
          </div>
          <form onSubmit={save} className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls}>Nome *</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} placeholder="Nome completo" required />
            </div>
            <div>
              <label className={labelCls}>Telefone *</label>
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={inputCls} placeholder="(00) 00000-0000" required />
            </div>
            <div>
              <label className={labelCls}>E-mail</label>
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={inputCls} placeholder="cliente@email.com" />
            </div>
            <div>
              <label className={labelCls}>Data de nascimento</label>
              <input type="date" value={form.birthDate} onChange={(e) => setForm({ ...form, birthDate: e.target.value })} className={inputCls} />
            </div>
            <div className="md:col-span-2">
              <label className={labelCls}>Endereço</label>
              <input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className={inputCls} placeholder="Rua, número, bairro, cidade" />
            </div>
            <div className="md:col-span-2">
              <label className={labelCls}>Observações</label>
              <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={inputCls} rows={3} placeholder="Preferências, alergias, observações do atendimento..." />
            </div>
            <div className="flex gap-2 md:col-span-2">
              <button type="submit" className={btnPrimary}>Salvar cliente</button>
              <button type="button" onClick={() => setShowForm(false)} className={btnGhost}>Cancelar</button>
            </div>
          </form>
        </Card>
      )}

      {filtered.length === 0 ? (
        <EmptyState title="Nenhum cliente encontrado" description="Ajuste a busca ou cadastre um novo cliente." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((c) => {
            const isBirthday = c.birthDate && c.birthDate.slice(5) === today.slice(5);
            return (
              <Card key={c.id}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-3">
                    <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#2f9bff]/15 text-base font-bold text-[#2f9bff]">
                      {c.name.charAt(0).toUpperCase()}
                    </span>
                    <div>
                      <h3 className="text-base font-semibold">{c.name}</h3>
                      <p className="text-sm text-zinc-400">{c.phone}</p>
                    </div>
                  </div>
                  {isBirthday && <Badge tone="amber"><Cake size={12} /> Hoje!</Badge>}
                </div>
                <div className="mt-3 space-y-1 text-sm text-zinc-300">
                  {c.email && <p className="truncate">{c.email}</p>}
                  {c.birthDate && (
                    <p className="text-zinc-400">
                      Nascimento: {fmtDate(c.birthDate)}
                      {c.birthDate.slice(5, 7) === today.slice(5, 7) && ` (dia ${fmtDayMonth(c.birthDate)})`}
                    </p>
                  )}
                  {c.address && <p className="truncate text-zinc-400">{c.address}</p>}
                  {c.notes && <p className="line-clamp-2 text-zinc-400">Obs.: {c.notes}</p>}
                </div>
                <p className="mt-3 text-xs text-zinc-500">
                  {visitsByClient.get(c.id) ?? 0} agendamento{(visitsByClient.get(c.id) ?? 0) === 1 ? '' : 's'} registrado{(visitsByClient.get(c.id) ?? 0) === 1 ? '' : 's'}
                </p>
                <div className="mt-4 flex gap-2">
                  <button onClick={() => openEdit(c)} className={btnGhost}>
                    <Pencil size={14} /> Editar
                  </button>
                  <button onClick={() => remove(c.id)} className={btnDanger}>
                    <Trash2 size={14} /> Excluir
                  </button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

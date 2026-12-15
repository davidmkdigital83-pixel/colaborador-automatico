'use client';

import { useMemo, useState } from 'react';
import type { Appointment, Client, FinancialTx, Professional, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { authFetch } from '@/lib/public-client';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { btnGhost, btnPrimary, fmtDate, inputCls, labelCls, todayISO, uid } from '../utils';

const HOURS = Array.from({ length: 12 }, (_, i) => `${String(8 + i).padStart(2, '0')}:00`);

type WaitItem = { id: string; name: string; phone: string; serviceId: string };

export default function AgendaPage() {
  const [view, setView] = useState<'dia' | 'semana'>('dia');
  const [date, setDate] = useState(todayISO());
  const [appointments, setAppointments] = useCollection<Appointment>('appointments');
  const [waitlist, setWaitlist] = useCollection<WaitItem>('waitlist');
  const [notice, setNotice] = useState('');

  const clients = useCollection<Client>('clients')[0];
  const services = useCollection<Service>('services')[0];
  const professionals = useCollection<Professional>('professionals')[0];

  const clientById = useMemo(() => new Map(clients.map((c) => [c.id, c])), [clients]);
  const serviceById = useMemo(() => new Map(services.map((s) => [s.id, s])), [services]);
  const professionalById = useMemo(
    () => new Map(professionals.map((p) => [p.id, p])),
    [professionals],
  );

  const [form, setForm] = useState({
    clientId: '',
    serviceId: '',
    professionalId: '',
    date: todayISO(),
    time: '09:00',
    encaixe: false,
  });
  const [waitForm, setWaitForm] = useState({ name: '', phone: '', serviceId: '' });

  const dayAppointments = useMemo(
    () => appointments.filter((a) => a.date === date).sort((a, b) => a.time.localeCompare(b.time)),
    [appointments, date],
  );

  const weekDays = useMemo(() => {
    const [y, m, d] = date.split('-').map(Number);
    const base = new Date(y, m - 1, d);
    const monday = new Date(base);
    const dow = (base.getDay() + 6) % 7;
    monday.setDate(base.getDate() - dow);
    return Array.from({ length: 7 }, (_, i) => {
      const dt = new Date(monday);
      dt.setDate(monday.getDate() + i);
      const mm = String(dt.getMonth() + 1).padStart(2, '0');
      const dd = String(dt.getDate()).padStart(2, '0');
      return {
        iso: `${dt.getFullYear()}-${mm}-${dd}`,
        label: dt.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }),
      };
    });
  }, [date]);

  const createAppointment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.clientId || !form.serviceId || !form.professionalId) {
      setNotice('Escolha cliente, serviço e profissional.');
      return;
    }
    const clash = appointments.some(
      (a) =>
        a.professionalId === form.professionalId &&
        a.date === form.date &&
        a.time === form.time &&
        a.status !== 'cancelado',
    );
    if (clash && !form.encaixe) {
      setNotice('Esse profissional já tem atendimento nesse horário. Marque "encaixe" para agendar mesmo assim.');
      return;
    }
    const id = uid();
    const svc = services.find((s) => s.id === form.serviceId);
    setAppointments((prev) => [
      ...prev,
      {
        id,
        clientId: form.clientId,
        serviceId: form.serviceId,
        professionalId: form.professionalId,
        date: form.date,
        time: form.time,
        status: 'agendado',
        price: svc?.price ?? 0,
        encaixe: form.encaixe || undefined,
      },
    ]);
    setNotice(
      form.encaixe
        ? 'Encaixe criado com sucesso.'
        : 'Agendamento criado com sucesso.',
    );
    setForm((f) => ({ ...f, encaixe: false }));
  };

  const setFinancial = useCollection<FinancialTx>('financial')[1];

  // Lembrete por WhatsApp: envia pela API configurada ou abre o wa.me.
  const sendReminder = async (appt: Appointment) => {
    const cli = clients.find((c) => c.id === appt.clientId);
    const svc = services.find((s) => s.id === appt.serviceId);
    const pro = professionals.find((p) => p.id === appt.professionalId);
    if (!cli?.phone) {
      setNotice('Cliente sem telefone cadastrado.');
      return;
    }
    const res = await authFetch('/api/whatsapp/reminder', {
      method: 'POST',
      body: JSON.stringify({
        appointment: {
          clientName: cli.name,
          clientPhone: cli.phone,
          serviceName: svc?.description ?? 'Atendimento',
          professionalName: pro?.name ?? '—',
          date: appt.date,
          time: appt.time,
        },
      }),
    }).catch(() => null);
    const json = (await res?.json().catch(() => ({}))) as { sent?: boolean; fallbackLink?: string; error?: string };
    if (json?.sent) setNotice(`Lembrete enviado para ${cli.name} no WhatsApp.`);
    else if (json?.fallbackLink) window.open(json.fallbackLink, '_blank', 'noopener');
    else setNotice(json?.error ?? 'Não foi possível enviar o lembrete.');
  };

  const setStatus = (id: string, status: Appointment['status']) => {
    const appt = appointments.find((a) => a.id === id);
    if (!appt) return;
    setAppointments((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
    // Atendimento concluído vira receita no financeiro (uma vez só, id fixo).
    const txId = `apt-${id}`;
    // Se já foi pago online, o webhook já lançou a receita.
    if (status === 'concluido' && appt.status !== 'concluido' && !appt.paid) {
      const svc = services.find((s) => s.id === appt.serviceId);
      const cli = clients.find((c) => c.id === appt.clientId);
      setFinancial((prev) =>
        prev.some((t) => t.id === txId)
          ? prev
          : [
              ...prev,
              {
                id: txId,
                description: `${svc?.description ?? 'Atendimento'} — ${cli?.name ?? 'Cliente'}`,
                amount: appt.price || svc?.price || 0,
                type: 'receita',
                date: appt.date,
                category: 'Serviços',
                paymentMethod: 'A definir',
                status: 'pago',
                professionalId: appt.professionalId,
              },
            ],
      );
    } else if (status !== 'concluido' && appt.status === 'concluido') {
      setFinancial((prev) => prev.filter((t) => t.id !== txId));
    }
  };

  const removeAppointment = (id: string) =>
    setAppointments((prev) => prev.filter((a) => a.id !== id));

  const addToWaitlist = (e: React.FormEvent) => {
    e.preventDefault();
    if (!waitForm.name || !waitForm.phone) return;
    setWaitlist((prev) => [...prev, { id: uid(), ...waitForm }]);
    setWaitForm({ name: '', phone: '', serviceId: '' });
  };

  const callFromWaitlist = (item: WaitItem) => {
    const client = clients.find((c) => c.phone === item.phone);
    setForm((f) => ({
      ...f,
      clientId: client?.id ?? '',
      serviceId: item.serviceId || f.serviceId,
      date,
    }));
    setWaitlist((prev) => prev.filter((w) => w.id !== item.id));
    setNotice(
      client
        ? `Cliente ${item.name} carregado no formulário de agendamento.`
        : `Cliente ${item.name} não está cadastrado — cadastre-o em Clientes e depois agende.`,
    );
  };

  const statusTone: Record<string, 'green' | 'blue' | 'amber' | 'red' | 'gray'> = {
    agendado: 'blue',
    concluido: 'green',
    cancelado: 'red',
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Agenda"
        subtitle="Grade de horários das 08h às 19h por profissional, novos agendamentos, encaixes e lista de espera."
      />
      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg border border-white/10 bg-[#1c1c26] p-1">
          <button
            onClick={() => setView('dia')}
            className={`rounded-md px-4 py-1.5 text-sm font-medium ${view === 'dia' ? 'bg-[#2f9bff] text-white' : 'text-zinc-400'}`}
          >
            Dia
          </button>
          <button
            onClick={() => setView('semana')}
            className={`rounded-md px-4 py-1.5 text-sm font-medium ${view === 'semana' ? 'bg-[#2f9bff] text-white' : 'text-zinc-400'}`}
          >
            Semana
          </button>
        </div>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls + ' w-auto'} />
        <span className="text-sm text-zinc-400">{fmtDate(date)}</span>
      </div>

      {view === 'semana' ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
          {weekDays.map((day) => {
            const list = appointments.filter((a) => a.date === day.iso && a.status !== 'cancelado');
            return (
              <Card key={day.iso} className={day.iso === todayISO() ? '!border-[#2f9bff]/50' : ''}>
                <button
                  className="w-full text-left"
                  onClick={() => {
                    setDate(day.iso);
                    setView('dia');
                  }}
                >
                  <p className="text-sm font-semibold capitalize">{day.label}</p>
                  <p className="mt-1 text-xs text-zinc-400">
                    {list.length} atendimento{list.length === 1 ? '' : 's'}
                  </p>
                  <ul className="mt-2 space-y-1">
                    {list.slice(0, 4).map((a) => (
                      <li key={a.id} className="truncate text-xs text-zinc-300">
                        {a.time} — {clientById.get(a.clientId)?.name ?? 'Cliente'}
                      </li>
                    ))}
                    {list.length > 4 && (
                      <li className="text-xs text-[#2f9bff]">+{list.length - 4} mais</li>
                    )}
                  </ul>
                </button>
              </Card>
            );
          })}
        </div>
      ) : (
        <Card>
          <h2 className="mb-4 text-base font-semibold">Grade do dia — {fmtDate(date)}</h2>
          {professionals.length === 0 ? (
            <EmptyState title="Sem profissionais" description="Cadastre profissionais para montar a grade." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] border-collapse text-sm">
                <thead>
                  <tr>
                    <th className="w-20 p-2 text-left text-xs text-zinc-400">Horário</th>
                    {professionals.map((p) => (
                      <th key={p.id} className="p-2 text-left text-xs text-zinc-400">
                        {p.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {HOURS.map((hour) => (
                    <tr key={hour} className="border-t border-white/5">
                      <td className="p-2 font-medium text-zinc-400">{hour}</td>
                      {professionals.map((p) => {
                        const appt = dayAppointments.find(
                          (a) =>
                            a.professionalId === p.id &&
                            a.time.slice(0, 2) === hour.slice(0, 2) &&
                            a.status !== 'cancelado',
                        );
                        if (!appt) return <td key={p.id} className="p-2 text-zinc-600">—</td>;
                        const service = serviceById.get(appt.serviceId);
                        return (
                          <td key={p.id} className="p-2">
                            <div
                              className="rounded-lg border-l-4 p-2"
                              style={{
                                borderColor: service?.color ?? '#2f9bff',
                                backgroundColor: '#0f0f14',
                              }}
                            >
                              <p className="font-semibold">
                                {clientById.get(appt.clientId)?.name ?? 'Cliente'}
                              </p>
                              <p className="text-xs text-zinc-400">
                                {appt.time} · {service?.description ?? 'Serviço'}
                              </p>
                              <div className="mt-1 flex flex-wrap gap-1">
                                <Badge tone={statusTone[appt.status] ?? 'gray'}>{appt.status}</Badge>
                                {(appt.encaixe || appt.status === 'encaixe') && <Badge tone="amber">Encaixe</Badge>}
                              </div>
                              {appt.status === 'agendado' && (
                                <div className="mt-2 flex gap-2">
                                  <button
                                    onClick={() => setStatus(appt.id, 'concluido')}
                                    className="text-xs font-medium text-[#34d399] hover:underline"
                                  >
                                    Concluir
                                  </button>
                                  <button
                                    onClick={() => setStatus(appt.id, 'cancelado')}
                                    className="text-xs font-medium text-red-300 hover:underline"
                                  >
                                    Cancelar
                                  </button>
                                  <button
                                    onClick={() => sendReminder(appt)}
                                    className="text-xs font-medium text-[#2f9bff] hover:underline"
                                  >
                                    Lembrete
                                  </button>
                                </div>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {dayAppointments.filter((a) => a.status === 'cancelado').length > 0 && (
            <div className="mt-4">
              <p className="text-xs font-medium text-zinc-400">Cancelados no dia</p>
              <ul className="mt-1 space-y-1">
                {dayAppointments
                  .filter((a) => a.status === 'cancelado')
                  .map((a) => (
                    <li key={a.id} className="flex items-center justify-between text-sm text-zinc-400">
                      <span>
                        {a.time} — {clientById.get(a.clientId)?.name} ({serviceById.get(a.serviceId)?.description})
                      </span>
                      <button onClick={() => removeAppointment(a.id)} className="text-xs text-red-300 hover:underline">
                        Excluir
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Novo agendamento</h2>
          <form onSubmit={createAppointment} className="space-y-3">
            <div>
              <label className={labelCls}>Cliente *</label>
              <select value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} className={inputCls}>
                <option value="">Selecione o cliente</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Serviço *</label>
                <select value={form.serviceId} onChange={(e) => setForm({ ...form, serviceId: e.target.value })} className={inputCls}>
                  <option value="">Selecione o serviço</option>
                  {services.map((s) => (
                    <option key={s.id} value={s.id}>{s.description}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Profissional *</label>
                <select value={form.professionalId} onChange={(e) => setForm({ ...form, professionalId: e.target.value })} className={inputCls}>
                  <option value="">Selecione o profissional</option>
                  {professionals.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Data</label>
                <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Horário</label>
                <select value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} className={inputCls}>
                  {HOURS.map((h) => (
                    <option key={h} value={h}>{h}</option>
                  ))}
                  <option value="08:30">08:30</option>
                  <option value="09:30">09:30</option>
                  <option value="10:30">10:30</option>
                  <option value="13:30">13:30</option>
                  <option value="14:30">14:30</option>
                  <option value="15:30">15:30</option>
                  <option value="16:30">16:30</option>
                  <option value="17:30">17:30</option>
                  <option value="18:30">18:30</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.encaixe}
                onChange={(e) => setForm({ ...form, encaixe: e.target.checked })}
                className="h-4 w-4 accent-[#2f9bff]"
              />
              Encaixe (fora da grade normal)
            </label>
            <button type="submit" className={btnPrimary}>Agendar</button>
          </form>
        </Card>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Lista de espera</h2>
          <form onSubmit={addToWaitlist} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Nome *</label>
                <input value={waitForm.name} onChange={(e) => setWaitForm({ ...waitForm, name: e.target.value })} className={inputCls} placeholder="Nome do cliente" />
              </div>
              <div>
                <label className={labelCls}>Telefone *</label>
                <input value={waitForm.phone} onChange={(e) => setWaitForm({ ...waitForm, phone: e.target.value })} className={inputCls} placeholder="(00) 00000-0000" />
              </div>
            </div>
            <div>
              <label className={labelCls}>Serviço desejado</label>
              <select value={waitForm.serviceId} onChange={(e) => setWaitForm({ ...waitForm, serviceId: e.target.value })} className={inputCls}>
                <option value="">Qualquer serviço</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>{s.description}</option>
                ))}
              </select>
            </div>
            <button type="submit" className={btnGhost}>Adicionar à lista de espera</button>
          </form>
          {waitlist.length === 0 ? (
            <p className="mt-4 text-sm text-zinc-500">Lista de espera vazia.</p>
          ) : (
            <ul className="mt-4 space-y-2">
              {waitlist.map((w) => (
                <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0f0f14] p-3 text-sm">
                  <span>
                    <strong>{w.name}</strong> · {w.phone}
                    {w.serviceId && ` · ${serviceById.get(w.serviceId)?.description ?? ''}`}
                  </span>
                  <span className="flex gap-2">
                    <button onClick={() => callFromWaitlist(w)} className="font-medium text-[#2f9bff] hover:underline">
                      Agendar
                    </button>
                    <button onClick={() => setWaitlist((prev) => prev.filter((x) => x.id !== w.id))} className="font-medium text-red-300 hover:underline">
                      Remover
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

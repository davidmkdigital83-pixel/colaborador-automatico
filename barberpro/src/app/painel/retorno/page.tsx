'use client';

import { useMemo, useState } from 'react';
import { MessageCircle, RotateCcw } from 'lucide-react';
import type { Appointment, Client } from '@/lib/types';
import { useCollection, useDoc } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import WhatsAppStatus from '@/components/WhatsAppStatus';
import { btnPrimary, diffDays, fmtDate, inputCls, labelCls, todayISO, waLink } from '../utils';

export default function RetornoPage() {
  const clients = useCollection<Client>('clients')[0];
  const appointments = useCollection<Appointment>('appointments')[0];
  const today = todayISO();

  const [days, setDays] = useState(30);
  const [template, setTemplate] = useState(
    'Olá, {nome}! Faz um tempo que você não aparece na barbearia. Sentimos sua falta! Que tal agendar um horário esta semana? Temos horários livres esperando por você.',
  );
  const [contactedList, setContactedList] = useDoc<string[]>('retorno-contatados', []);
  const contactedIds = new Set(contactedList);
  const [notice, setNotice] = useState('');

  const lastVisitByClient = useMemo(() => {
    const map = new Map<string, string>();
    appointments.forEach((a) => {
      const cur = map.get(a.clientId);
      if (!cur || a.date > cur) map.set(a.clientId, a.date);
    });
    return map;
  }, [appointments]);

  const missing = useMemo(
    () =>
      clients
        .map((c) => {
          const last = lastVisitByClient.get(c.id);
          return {
            client: c,
            last,
            daysSince: last ? diffDays(last, today) : null,
          };
        })
        .filter((r) => r.daysSince === null || r.daysSince >= days)
        .sort((a, b) => (b.daysSince ?? 9999) - (a.daysSince ?? 9999)),
    [clients, lastVisitByClient, days, today],
  );

  const markContacted = (id: string, name: string) => {
    setContactedList((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setNotice(`Retorno registrado para ${name}.`);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Retorno de clientes"
        subtitle="Mensagens automáticas para clientes que não voltam há X dias — traga-os de volta à cadeira."
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Clientes sem retorno" value={String(missing.length)} icon={<RotateCcw size={18} />} />
        <Stat
          label="Nunca vieram / sem registro"
          value={String(missing.filter((m) => m.daysSince === null).length)}
        />
        <Stat label="Já contactados" value={String(contactedIds.size)} />
      </div>

      <WhatsAppStatus />

      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card>
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <h2 className="text-base font-semibold">Clientes sem voltar há</h2>
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className={inputCls + ' w-auto'}>
                <option value={30}>30 dias</option>
                <option value={45}>45 dias</option>
                <option value={60}>60 dias</option>
                <option value={90}>90 dias</option>
              </select>
            </div>
            {missing.length === 0 ? (
              <EmptyState
                title="Ninguém sem retorno"
                description="Todos os clientes voltaram dentro do período escolhido."
              />
            ) : (
              <ul className="divide-y divide-white/5">
                {missing.map(({ client, last, daysSince }) => (
                  <li key={client.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                    <div>
                      <p className="font-semibold">{client.name}</p>
                      <p className="text-xs text-zinc-400">
                        {client.phone} ·{' '}
                        {daysSince === null
                          ? 'Nenhum atendimento registrado'
                          : `Última visita em ${fmtDate(last!)} — há ${daysSince} dias`}
                      </p>
                    </div>
                    <span className="flex items-center gap-2">
                      {contactedIds.has(client.id) ? (
                        <Badge tone="green">Contactado</Badge>
                      ) : (
                        <Badge tone="amber">Sem retorno</Badge>
                      )}
                      <a
                        href={waLink(client.phone, template.replace('{nome}', client.name.split(' ')[0]))}
                        target="_blank"
                        rel="noreferrer"
                        onClick={() => markContacted(client.id, client.name)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#34d399]/15 px-3 py-1.5 text-xs font-semibold text-[#34d399] hover:bg-[#34d399]/25"
                      >
                        <MessageCircle size={13} /> Chamar no WhatsApp
                      </a>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Mensagem de retorno</h2>
          <label className={labelCls}>Texto (use {'{nome}'} para o primeiro nome)</label>
          <textarea
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className={inputCls}
            rows={7}
          />
          <p className="mt-3 text-xs text-zinc-500">
            A lista é recalculada automaticamente a partir da última visita registrada na agenda.
            Ajuste o período (30, 45, 60 ou 90 dias) para ampliar ou reduzir o público.
          </p>
          <button
            onClick={() => setNotice('Modelo de mensagem atualizado.')}
            className={btnPrimary + ' mt-4'}
          >
            Salvar modelo
          </button>
        </Card>
      </div>
    </div>
  );
}

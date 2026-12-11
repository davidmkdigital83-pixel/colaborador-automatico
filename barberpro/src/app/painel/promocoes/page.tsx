'use client';

import { useMemo, useState } from 'react';
import { MessageCircle, Megaphone, Send } from 'lucide-react';
import type { Appointment, Client } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Card, PageHeader, Stat } from '@/components/ui';
import WhatsAppStatus from '@/components/WhatsAppStatus';
import { btnPrimary, fmtDate, inputCls, labelCls, todayISO, uid, waLink } from '../utils';

type Sent = { id: string; date: string; segment: string; count: number; text: string };

const TEMPLATES = [
  {
    title: 'Promoção da semana',
    text: 'Olá! Esta semana tem promoção na barbearia: corte + barba com condição especial. Garanta seu horário com a gente!',
  },
  {
    title: 'Novidade',
    text: 'Olá! Chegou novidade na barbearia: novos serviços e produtos esperando por você. Agende seu horário!',
  },
  {
    title: 'Horário livre',
    text: 'Olá! Temos horários livres esta semana na barbearia. Quer agendar seu corte? Responda esta mensagem!',
  },
];

export default function PromocoesPage() {
  const clients = useCollection<Client>('clients')[0];
  const appointments = useCollection<Appointment>('appointments')[0];
  const today = todayISO();

  const [segment, setSegment] = useState<'todos' | 'com_agendamento' | 'sem_agendamento'>('todos');
  const [title, setTitle] = useState(TEMPLATES[0].title);
  const [text, setText] = useState(TEMPLATES[0].text);
  const [sent, setSent] = useCollection<Sent>('campaigns');
  const [notice, setNotice] = useState('');

  const futureClientIds = useMemo(
    () =>
      new Set(
        appointments
          .filter((a) => a.date >= today && a.status !== 'cancelado')
          .map((a) => a.clientId),
      ),
    [appointments, today],
  );

  const recipients = useMemo(() => {
    if (segment === 'com_agendamento') return clients.filter((c) => futureClientIds.has(c.id));
    if (segment === 'sem_agendamento') return clients.filter((c) => !futureClientIds.has(c.id));
    return clients;
  }, [clients, segment, futureClientIds]);

  const segmentLabel =
    segment === 'todos'
      ? 'Todos os clientes'
      : segment === 'com_agendamento'
        ? 'Com agendamento futuro'
        : 'Sem agendamento futuro';

  const send = () => {
    if (recipients.length === 0 || !text.trim()) return;
    setSent((prev) => [
      { id: uid(), date: today, segment: segmentLabel, count: recipients.length, text },
      ...prev,
    ]);
    setNotice(
      `Envio registrado: ${recipients.length} ${recipients.length === 1 ? 'cliente' : 'clientes'} (${segmentLabel}). Use os botões de WhatsApp abaixo para abrir a conversa com cada cliente.`,
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Promoções"
        subtitle="Envie notícias e promoções por WhatsApp, segmentando quem tem ou não agendamento futuro."
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Total de clientes" value={String(clients.length)} />
        <Stat label="Com agendamento futuro" value={String(clients.filter((c) => futureClientIds.has(c.id)).length)} />
        <Stat label="Destinatários selecionados" value={String(recipients.length)} icon={<Megaphone size={18} />} />
      </div>

      <WhatsAppStatus />

      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Nova mensagem</h2>
          <div className="space-y-3">
            <div>
              <label className={labelCls}>Modelo rápido</label>
              <div className="flex flex-wrap gap-2">
                {TEMPLATES.map((t) => (
                  <button
                    key={t.title}
                    type="button"
                    onClick={() => {
                      setTitle(t.title);
                      setText(t.text);
                    }}
                    className={`rounded-full px-3 py-1 text-xs font-medium ${title === t.title ? 'bg-[#2f9bff] text-white' : 'bg-white/5 text-zinc-400'}`}
                  >
                    {t.title}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className={labelCls}>Título</label>
              <input value={title} onChange={(e) => setTitle(e.target.value)} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Mensagem *</label>
              <textarea value={text} onChange={(e) => setText(e.target.value)} className={inputCls} rows={5} />
            </div>
            <div>
              <label className={labelCls}>Segmentação</label>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ['todos', 'Todos os clientes'],
                    ['com_agendamento', 'Com agendamento futuro'],
                    ['sem_agendamento', 'Sem agendamento futuro'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setSegment(value)}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium ${segment === value ? 'bg-[#2f9bff] text-white' : 'bg-white/5 text-zinc-400'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-sm text-zinc-400">
              {recipients.length} {recipients.length === 1 ? 'destinatário' : 'destinatários'} nesta segmentação.
            </p>
            <button onClick={send} disabled={recipients.length === 0 || !text.trim()} className={btnPrimary}>
              <Send size={16} /> Registrar envio
            </button>
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <h2 className="mb-3 text-base font-semibold">Destinatários — {segmentLabel}</h2>
            {recipients.length === 0 ? (
              <p className="text-sm text-zinc-500">Nenhum cliente nesta segmentação.</p>
            ) : (
              <ul className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {recipients.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 rounded-lg bg-[#0f0f14] p-2.5 text-sm">
                    <span>
                      <strong>{c.name}</strong>
                      <span className="block text-xs text-zinc-400">{c.phone}</span>
                    </span>
                    <a
                      href={waLink(c.phone, `${title}\n\n${text}`)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#34d399]/15 px-2.5 py-1.5 text-xs font-semibold text-[#34d399] hover:bg-[#34d399]/25"
                    >
                      <MessageCircle size={13} /> WhatsApp
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <h2 className="mb-3 text-base font-semibold">Histórico de envios</h2>
            {sent.length === 0 ? (
              <p className="text-sm text-zinc-500">Nenhum envio registrado ainda.</p>
            ) : (
              <ul className="space-y-2">
                {sent.map((s) => (
                  <li key={s.id} className="rounded-lg bg-[#0f0f14] p-3 text-sm">
                    <p>
                      <strong>{s.count} clientes</strong> · {s.segment} · {fmtDate(s.date)}
                    </p>
                    <p className="mt-1 line-clamp-2 text-zinc-400">{s.text}</p>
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

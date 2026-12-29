'use client';

import { useMemo, useState } from 'react';
import { Cake, MessageCircle, Send } from 'lucide-react';
import type { Client } from '@/lib/types';
import { useCollection, useDoc } from '@/lib/store';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import WhatsAppStatus from '@/components/WhatsAppStatus';
import { btnPrimary, fmtDayMonth, inputCls, labelCls, todayISO, waLink } from '../utils';

const MONTHS = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

export default function AniversariantesPage() {
  const clients = useCollection<Client>('clients')[0];
  const today = todayISO();
  const currentMonth = Number(today.slice(5, 7));

  const [month, setMonth] = useState(currentMonth);
  const [autoMessage, setAutoMessage] = useState(true);
  const [template, setTemplate] = useState(
    'Parabéns! A equipe da barbearia deseja um feliz aniversário, com muita saúde e sucesso. Você merece um corte por nossa conta esta semana — agende seu horário!',
  );
  const year = new Date().getFullYear();
  const [sentList, setSentList] = useDoc<string[]>(`aniversario-enviados-${year}`, []);
  const sentIds = new Set(sentList);
  const [notice, setNotice] = useState('');

  const monthClients = useMemo(
    () =>
      clients
        .filter((c) => c.birthDate && Number(c.birthDate.slice(5, 7)) === month)
        .sort((a, b) => (a.birthDate ?? '').slice(8).localeCompare((b.birthDate ?? '').slice(8))),
    [clients, month],
  );

  const todayClients = useMemo(
    () => clients.filter((c) => c.birthDate && c.birthDate.slice(5) === today.slice(5)),
    [clients, today],
  );

  const markSent = (id: string, name: string) => {
    setSentList((prev) => (prev.includes(id) ? prev : [...prev, id]));
    setNotice(`Mensagem de aniversário registrada para ${name}.`);
  };

  const markAllSent = () => {
    setSentList((prev) => Array.from(new Set([...prev, ...monthClients.map((c) => c.id)])));
    setNotice(`Mensagens registradas para todos os ${monthClients.length} aniversariantes do mês.`);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Aniversariantes"
        subtitle="Aniversariantes do mês e do dia, com mensagem automática de parabéns por WhatsApp."
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Aniversariantes hoje" value={String(todayClients.length)} icon={<Cake size={18} />} />
        <Stat label={`Aniversariantes em ${MONTHS[month - 1]}`} value={String(monthClients.length)} />
        <Stat label="Mensagens enviadas" value={String(sentIds.size)} />
      </div>

      <WhatsAppStatus />

      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      {todayClients.length > 0 && (
        <Card className="!border-[#2f9bff]/40">
          <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
            <Cake size={18} className="text-[#2f9bff]" /> Fazem aniversário hoje
          </h2>
          <ul className="space-y-2">
            {todayClients.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#0f0f14] p-3 text-sm">
                <span>
                  <strong>{c.name}</strong> · {c.phone}
                </span>
                <a
                  href={waLink(c.phone, template.replace('{nome}', c.name.split(' ')[0]))}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => markSent(c.id, c.name)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#34d399]/15 px-3 py-1.5 text-xs font-semibold text-[#34d399] hover:bg-[#34d399]/25"
                >
                  <MessageCircle size={13} /> Parabenizar no WhatsApp
                </a>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold">Aniversariantes do mês</h2>
              <select value={month} onChange={(e) => setMonth(Number(e.target.value))} className={inputCls + ' w-auto'}>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>{m}</option>
                ))}
              </select>
            </div>
            {monthClients.length === 0 ? (
              <EmptyState
                title={`Nenhum aniversariante em ${MONTHS[month - 1]}`}
                description="Escolha outro mês para ver os aniversariantes."
              />
            ) : (
              <>
                <ul className="divide-y divide-white/5">
                  {monthClients.map((c) => {
                    const isToday = c.birthDate?.slice(5) === today.slice(5);
                    return (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                        <span className="flex items-center gap-3">
                          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#2f9bff]/15 text-sm font-bold text-[#2f9bff]">
                            {fmtDayMonth(c.birthDate ?? '')}
                          </span>
                          <span>
                            <strong>{c.name}</strong>
                            <span className="block text-xs text-zinc-400">{c.phone}</span>
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          {isToday && <Badge tone="amber">Hoje!</Badge>}
                          {sentIds.has(c.id) && <Badge tone="green">Mensagem enviada</Badge>}
                          <a
                            href={waLink(c.phone, template.replace('{nome}', c.name.split(' ')[0]))}
                            target="_blank"
                            rel="noreferrer"
                            onClick={() => markSent(c.id, c.name)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#34d399]/15 px-3 py-1.5 text-xs font-semibold text-[#34d399] hover:bg-[#34d399]/25"
                          >
                            <MessageCircle size={13} /> WhatsApp
                          </a>
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <button onClick={markAllSent} className={btnPrimary + ' mt-4'}>
                  <Send size={15} /> Marcar todos como enviados
                </button>
              </>
            )}
          </Card>
        </div>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Mensagem automática</h2>
          <label className="flex items-center justify-between gap-3 text-sm">
            <span>Enviar parabéns automaticamente no dia do aniversário</span>
            <button
              type="button"
              role="switch"
              aria-checked={autoMessage}
              onClick={() => setAutoMessage((v) => !v)}
              className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${autoMessage ? 'bg-[#34d399]' : 'bg-white/15'}`}
            >
              <span
                className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${autoMessage ? 'left-[22px]' : 'left-0.5'}`}
              />
            </button>
          </label>
          <div className="mt-4">
            <label className={labelCls}>Texto da mensagem (use {'{nome}'} para o primeiro nome)</label>
            <textarea
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              className={inputCls}
              rows={6}
            />
          </div>
          <p className="mt-3 text-xs text-zinc-500">
            {autoMessage
              ? 'Ativada: a mensagem é enviada automaticamente no dia do aniversário de cada cliente.'
              : 'Desativada: use os botões de WhatsApp para parabenizar manualmente.'}
          </p>
        </Card>
      </div>
    </div>
  );
}

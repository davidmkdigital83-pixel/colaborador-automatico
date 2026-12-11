'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { isDemoMode } from '@/lib/auth';
import { formatBRL, formatDateBR } from '@/lib/data';
import {
  DEMO_SLUG,
  book,
  getEstablishment,
  getSlots,
  isLoggedIn,
  type PublicBundle,
} from '@/lib/public-client';
import { weekDayName } from '@/lib/settings';

function localISO(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function nextDays(n: number): { iso: string; label: string }[] {
  const weekday = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  return Array.from({ length: n }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i);
    return { iso: localISO(d), label: `${weekday[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}` };
  });
}

const STEPS = ['Serviço', 'Dia', 'Profissional', 'Horário'];

function Agendar() {
  const router = useRouter();
  const params = useSearchParams();
  const slug = params.get('e') || (isDemoMode() ? DEMO_SLUG : '');

  const [data, setData] = useState<PublicBundle | null>(null);
  const [loadError, setLoadError] = useState('');
  const days = useMemo(() => nextDays(21), []);

  const [serviceId, setServiceId] = useState(params.get('s') ?? '');
  const [date, setDate] = useState(params.get('d') ?? '');
  const [professionalId, setProfessionalId] = useState(params.get('p') ?? '');
  const [time, setTime] = useState(params.get('t') ?? '');
  const [step, setStep] = useState(() => {
    if (params.get('t')) return 4;
    if (params.get('p')) return 4;
    if (params.get('d')) return 3;
    if (params.get('s')) return 2;
    return 1;
  });
  const [slots, setSlots] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<{ whatsapp?: boolean } | null>(null);

  useEffect(() => {
    if (!slug) {
      router.replace('/buscar');
      return;
    }
    getEstablishment(slug)
      .then(setData)
      .catch((e: Error) => setLoadError(e.message));
  }, [slug, router]);

  useEffect(() => {
    if (step !== 4 || !serviceId || !professionalId || !date) return;
    let alive = true;
    setSlots(null);
    getSlots({ slug, date, serviceId, professionalId })
      .then((s) => alive && setSlots(s))
      .catch((e: Error) => alive && (setSlots([]), setError(e.message)));
    return () => {
      alive = false;
    };
  }, [step, slug, date, serviceId, professionalId]);

  if (loadError) return <main className="mx-auto max-w-2xl p-6"><EmptyState title="Não foi possível abrir a agenda" text={loadError} /></main>;
  if (!data) return <main className="muted mx-auto max-w-2xl p-6 text-sm">Carregando…</main>;

  const { establishment: est, services, professionals } = data;
  const service = services.find((s) => s.id === serviceId);
  const professional = professionals.find((p) => p.id === professionalId);
  const openDays = days.filter((d) => {
    const h = est.hours.find((x) => x.day === weekDayName(d.iso));
    return h && !h.closed;
  });
  const availablePros = professionals.filter(
    (p) =>
      (!service || !p.serviceIds.length || p.serviceIds.includes(service.id)) &&
      (!date || !p.workDays?.length || p.workDays.includes(weekDayName(date))),
  );

  async function confirm() {
    setError('');
    if (!service || !professional || !date || !time) {
      setError('Escolha serviço, dia, profissional e horário antes de confirmar.');
      return;
    }
    if (!(await isLoggedIn())) {
      const back = `/agendar?e=${slug}&s=${service.id}&d=${date}&p=${professional.id}&t=${time}`;
      router.push(`/login?next=${encodeURIComponent(back)}`);
      return;
    }
    setSending(true);
    try {
      const r = await book({ slug, serviceId: service.id, professionalId: professional.id, date, time });
      setDone({ whatsapp: r.sentWhatsApp });
    } catch (e) {
      setError((e as Error).message);
      if ((e as { status?: number }).status === 409) {
        setTime('');
        setSlots(await getSlots({ slug, date, serviceId: service.id, professionalId: professional.id }).catch(() => []));
      }
    } finally {
      setSending(false);
    }
  }

  if (done && service && professional) {
    return (
      <main className="mx-auto max-w-xl p-6">
        <Card>
          <h1 className="mb-2 text-2xl font-extrabold">Horário marcado! ✓</h1>
          <p>
            <strong>{service.name}</strong> com {professional.name}
          </p>
          <p>
            {formatDateBR(date)} às {time} · {formatBRL(service.price)}
          </p>
          <p className="muted mt-2 text-sm">
            {est.name}
            {est.address ? ` — ${est.address}` : ''}
            {done.whatsapp ? '. A confirmação foi enviada no seu WhatsApp.' : '.'}
          </p>
          <div className="mt-4 flex gap-2">
            <Link href="/meus-agendamentos" className="btn-primary">
              Meus agendamentos
            </Link>
            <Link href={`/estabelecimento/${est.slug}`} className="btn">
              Voltar à barbearia
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl p-4 md:p-6">
      <PageHeader title="Agendar horário" subtitle={est.name} />

      <div className="mb-5 flex flex-wrap gap-2">
        {STEPS.map((label, i) => (
          <button
            key={label}
            onClick={() => i + 1 < step && setStep(i + 1)}
            className={`rounded-full border border-[#2a2a38] px-3 py-1.5 text-sm font-bold ${
              step === i + 1 ? 'bg-[#2f9bff] text-white' : 'bg-[#1c1c26] text-[#9aa0b0]'
            }`}
          >
            {i + 1}. {label}
          </button>
        ))}
      </div>

      {step === 1 &&
        (services.length === 0 ? (
          <EmptyState title="Esta barbearia ainda não cadastrou serviços" />
        ) : (
          <div className="grid gap-3">
            {services.map((s) => (
              <button
                key={s.id}
                onClick={() => {
                  setServiceId(s.id);
                  setProfessionalId('');
                  setTime('');
                  setStep(2);
                }}
                className={`card flex items-center justify-between text-left hover:border-[#2f9bff] ${s.id === serviceId ? 'border-[#2f9bff]' : ''}`}
              >
                <span>
                  <strong>{s.name}</strong>
                  <span className="muted block text-sm">
                    {s.durationMin} min{s.category ? ` · ${s.category}` : ''}
                  </span>
                </span>
                <strong>{formatBRL(s.price)}</strong>
              </button>
            ))}
          </div>
        ))}

      {step === 2 && (
        <Card>
          <h2 className="mb-3 text-lg font-bold">Escolha o dia</h2>
          {openDays.length === 0 ? (
            <p className="muted text-sm">A barbearia não tem dias de funcionamento cadastrados.</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-2">
              {openDays.map((d) => (
                <button
                  key={d.iso}
                  onClick={() => {
                    setDate(d.iso);
                    setProfessionalId('');
                    setTime('');
                    setStep(3);
                  }}
                  className={`${date === d.iso ? 'btn-primary !px-2 !py-2 text-sm' : 'btn'} capitalize`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          )}
          <button className="btn mt-4" onClick={() => setStep(1)}>
            Voltar
          </button>
        </Card>
      )}

      {step === 3 && (
        <div>
          <h2 className="mb-3 text-lg font-bold">Escolha o profissional</h2>
          {availablePros.length === 0 ? (
            <EmptyState title="Ninguém atende esse serviço nesse dia" text="Volte e escolha outro dia." />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {availablePros.map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    setProfessionalId(p.id);
                    setTime('');
                    setStep(4);
                  }}
                  className="card text-left hover:border-[#2f9bff]"
                >
                  <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-[#2f9bff] font-extrabold">
                    {p.photoInitials}
                  </span>
                  <strong>{p.name}</strong>
                  <span className="muted block text-xs">
                    {p.workStart}–{p.workEnd}
                  </span>
                </button>
              ))}
            </div>
          )}
          <button className="btn mt-4" onClick={() => setStep(2)}>
            Voltar
          </button>
        </div>
      )}

      {step === 4 && (
        <Card>
          <h2 className="mb-3 text-lg font-bold">Escolha o horário e confirme</h2>
          {slots === null ? (
            <p className="muted text-sm">Buscando horários livres…</p>
          ) : slots.length === 0 ? (
            <p className="muted text-sm">Sem horários livres nesse dia. Volte e escolha outro dia ou profissional.</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(80px,1fr))] gap-2">
              {slots.map((t) => (
                <button key={t} onClick={() => setTime(t)} className={time === t ? 'btn-green !px-2 !py-2 text-sm' : 'btn'}>
                  {t}
                </button>
              ))}
            </div>
          )}

          {service && professional && (
            <div className="mt-5 rounded-lg border border-[#2a2a38] p-4 text-sm">
              <h3 className="mb-2 font-bold">Resumo</h3>
              <p>
                <strong>{service.name}</strong> — {service.durationMin} min
              </p>
              <p>Profissional: {professional.name}</p>
              <p>
                Data: {date ? formatDateBR(date) : '—'} às {time || '—'}
              </p>
              <p className="mt-1 text-lg font-extrabold">Total: {formatBRL(service.price)}</p>
              {est.payments.length > 0 && <p className="muted">Pagamento no local: {est.payments.join(', ')}.</p>}
            </div>
          )}

          {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
          <div className="mt-4 flex gap-2">
            <button className="btn" onClick={() => setStep(3)}>
              Voltar
            </button>
            <button className="btn-green" onClick={confirm} disabled={!time || sending}>
              {sending ? 'Confirmando…' : 'Confirmar agendamento'}
            </button>
          </div>
          <p className="muted mt-3 text-xs">Para confirmar é preciso entrar na sua conta — leva menos de 1 minuto.</p>
        </Card>
      )}
    </main>
  );
}

export default function AgendarPage() {
  return (
    <Suspense fallback={null}>
      <Agendar />
    </Suspense>
  );
}

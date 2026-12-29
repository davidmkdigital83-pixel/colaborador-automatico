'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Star } from 'lucide-react';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { isDemoMode, signOut } from '@/lib/auth';
import { formatBRL, formatDateBR } from '@/lib/data';
import {
  cancelAppointment,
  demoLogout,
  getMe,
  reviewAppointment,
  type Me,
  type MyAppointment,
} from '@/lib/public-client';

const STATUS_LABEL: Record<string, string> = {
  agendado: 'Agendado',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
  encaixe: 'Encaixe',
};

function ReviewForm({ appt, onDone }: { appt: MyAppointment; onDone: () => void }) {
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  return (
    <div className="mt-3 rounded-lg border border-[#2a2a38] p-3">
      <div className="mb-2 flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} onClick={() => setRating(n)} aria-label={`${n} estrelas`}>
            <Star size={22} className={n <= rating ? 'fill-amber-300 text-amber-300' : 'text-zinc-600'} />
          </button>
        ))}
      </div>
      <textarea
        className="input"
        rows={2}
        placeholder="Conte como foi (opcional)"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      {error && <p className="mt-2 text-sm text-red-300">{error}</p>}
      <button
        className="btn-primary mt-2 !py-2 text-sm"
        disabled={sending}
        onClick={async () => {
          setSending(true);
          try {
            await reviewAppointment(appt, rating, comment.trim());
            onDone();
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setSending(false);
          }
        }}
      >
        Enviar avaliação
      </button>
    </div>
  );
}

export default function MeusAgendamentosPage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState('');
  const [reviewing, setReviewing] = useState<string | null>(null);

  const reload = useCallback(() => {
    getMe()
      .then(setMe)
      .catch((e: Error & { status?: number }) => {
        if (e.status === 401) router.replace('/login?next=/meus-agendamentos');
        else setError(e.message);
      });
  }, [router]);

  useEffect(reload, [reload]);

  async function cancel(a: MyAppointment) {
    if (!window.confirm('Cancelar este horário?')) return;
    try {
      await cancelAppointment(a);
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function logout() {
    if (isDemoMode()) demoLogout();
    else await signOut();
    router.replace('/login');
  }

  if (error && !me) return <main className="mx-auto max-w-2xl p-6"><EmptyState title="Algo deu errado" text={error} /></main>;
  if (!me) return <main className="muted mx-auto max-w-2xl p-6 text-sm">Carregando…</main>;

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const upcoming = me.appointments.filter((a) => a.date >= today && a.status === 'agendado').reverse();
  const past = me.appointments.filter((a) => !(a.date >= today && a.status === 'agendado'));

  const renderCard = (a: MyAppointment) => (
    <Card key={`${a.establishmentId}-${a.id}`}>
      <div className="flex flex-wrap justify-between gap-3">
        <div>
          <strong className="text-lg">{a.serviceName}</strong>
          <p className="muted text-sm">
            {formatDateBR(a.date)} às {a.time} · com {a.professionalName}
          </p>
          <p className="muted text-sm">
            {a.establishmentSlug ? (
              <Link href={`/estabelecimento/${a.establishmentSlug}`} className="hover:text-white">
                {a.establishmentName}
              </Link>
            ) : (
              a.establishmentName
            )}{' '}
            · {formatBRL(a.price)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <Badge tone={a.status}>{STATUS_LABEL[a.status] ?? a.status}</Badge>
          {a.status === 'agendado' && a.date >= today && (
            <button className="btn" onClick={() => cancel(a)}>
              Cancelar
            </button>
          )}
          {a.status === 'concluido' && !a.reviewed && reviewing !== a.id && (
            <button className="btn" onClick={() => setReviewing(a.id)}>
              Avaliar
            </button>
          )}
          {a.reviewed && <span className="muted text-xs">Avaliado ✓</span>}
        </div>
      </div>
      {reviewing === a.id && (
        <ReviewForm
          appt={a}
          onDone={() => {
            setReviewing(null);
            reload();
          }}
        />
      )}
    </Card>
  );

  return (
    <main className="mx-auto max-w-3xl p-4 md:p-6">
      <PageHeader
        title={`Olá, ${me.name.split(' ')[0]}!`}
        subtitle="Seus horários marcados e o histórico."
        action={
          <div className="flex gap-2">
            <Link href="/buscar" className="btn-green">
              Novo agendamento
            </Link>
            <button className="btn" onClick={logout}>
              Sair
            </button>
          </div>
        }
      />
      {error && <p className="mb-3 text-sm text-red-300">{error}</p>}

      <h2 className="mb-3 text-lg font-bold">Próximos</h2>
      {upcoming.length === 0 ? (
        <EmptyState title="Nenhum horário marcado" text="Que tal marcar o próximo corte? Leva menos de 1 minuto." />
      ) : (
        <div className="grid gap-3">{upcoming.map(renderCard)}</div>
      )}

      {past.length > 0 && (
        <>
          <h2 className="mb-3 mt-8 text-lg font-bold">Histórico</h2>
          <div className="grid gap-3">{past.map(renderCard)}</div>
        </>
      )}
    </main>
  );
}

'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Clock, Instagram, MapPin, Phone, Star } from 'lucide-react';
import { Badge, Card, EmptyState } from '@/components/ui';
import { formatBRL, formatDateBR } from '@/lib/data';
import { getEstablishment, type PublicBundle } from '@/lib/public-client';

type Tab = 'servicos' | 'profissionais' | 'pacotes' | 'produtos' | 'avaliacoes' | 'info';

const TABS: { id: Tab; label: string }[] = [
  { id: 'servicos', label: 'Serviços' },
  { id: 'profissionais', label: 'Profissionais' },
  { id: 'pacotes', label: 'Pacotes' },
  { id: 'produtos', label: 'Produtos' },
  { id: 'avaliacoes', label: 'Avaliações' },
  { id: 'info', label: 'Horários e contato' },
];

export default function EstabelecimentoPage() {
  const { slug } = useParams<{ slug: string }>();
  const [tab, setTab] = useState<Tab>('servicos');
  const [data, setData] = useState<PublicBundle | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    getEstablishment(slug)
      .then(setData)
      .catch((e: Error) => setError(e.message));
  }, [slug]);

  if (error)
    return (
      <main className="mx-auto max-w-3xl p-6">
        <EmptyState title="Barbearia não encontrada" text={error} />
        <p className="mt-4">
          <Link href="/buscar" className="btn">Buscar barbearias</Link>
        </p>
      </main>
    );
  if (!data) return <main className="muted mx-auto max-w-3xl p-6 text-sm">Carregando…</main>;

  const { establishment: est, services, professionals, products, packages, reviews } = data;
  const initials = est.name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  const bookHref = (q = '') => `/agendar?e=${est.slug}${q}`;

  return (
    <main className="mx-auto max-w-5xl p-4 md:p-6">
      <div className="mb-4 flex min-h-[170px] items-end rounded-2xl bg-gradient-to-br from-[#2f9bff] to-[#1c1c26] p-5">
        <div className="flex items-center gap-4">
          <span className="flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-white/20 bg-[#0f0f14] text-2xl font-extrabold">
            {initials}
          </span>
          <div>
            <h1 className="text-2xl font-extrabold md:text-3xl">{est.name}</h1>
            <p className="text-sm opacity-90">
              {est.reviewCount > 0 && (
                <>
                  ★ {est.rating.toFixed(1)} ({est.reviewCount} avaliações) ·{' '}
                </>
              )}
              {est.address || [est.city, est.state].filter(Boolean).join('/')}
            </p>
          </div>
        </div>
      </div>

      {est.description && <p className="muted mb-4">{est.description}</p>}

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Link href={bookHref()} className="btn-green">
          Agendar horário
        </Link>
        {TABS.map((t) => (
          <button key={t.id} onClick={() => setTab(t.id)} className={tab === t.id ? 'btn-primary !py-2 text-sm' : 'btn'}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'servicos' &&
        (services.length === 0 ? (
          <EmptyState title="Nenhum serviço cadastrado ainda" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {services.map((s) => (
              <Card key={s.id}>
                <div className="flex items-start justify-between gap-2">
                  <strong>{s.name}</strong>
                  {s.category && <Badge>{s.category}</Badge>}
                </div>
                <p className="muted my-2 text-sm">{s.durationMin} min</p>
                <p className="mb-3 text-xl font-extrabold">{formatBRL(s.price)}</p>
                <Link href={bookHref(`&s=${s.id}`)} className="btn-primary w-full !py-2 text-sm">
                  Agendar
                </Link>
              </Card>
            ))}
          </div>
        ))}

      {tab === 'profissionais' &&
        (professionals.length === 0 ? (
          <EmptyState title="Nenhum profissional cadastrado ainda" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {professionals.map((p) => (
              <Card key={p.id}>
                <div className="flex items-center gap-3">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#2f9bff] font-extrabold">
                    {p.photoInitials}
                  </span>
                  <div>
                    <strong>{p.name}</strong>
                    <p className="muted text-xs">
                      {p.serviceIds.length} serviços · {p.workStart}–{p.workEnd}
                    </p>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        ))}

      {tab === 'pacotes' &&
        (packages.length === 0 ? (
          <EmptyState title="Nenhum pacote disponível" />
        ) : (
          <div className="grid gap-3">
            {packages.map((p) => (
              <Card key={p.id}>
                <div className="flex flex-wrap justify-between gap-3">
                  <div>
                    <strong>{p.name}</strong>
                    {p.description && <p className="muted my-1 text-sm">{p.description}</p>}
                    <p className="text-sm">
                      {p.sessions} sessões{p.validDays ? ` · válido por ${p.validDays} dias` : ''}
                    </p>
                  </div>
                  <div className="text-right">
                    {p.originalPrice > p.price && (
                      <p className="muted text-sm line-through">{formatBRL(p.originalPrice)}</p>
                    )}
                    <p className="text-2xl font-extrabold text-[#34d399]">{formatBRL(p.price)}</p>
                  </div>
                </div>
              </Card>
            ))}
            <p className="muted text-sm">Pacotes são vendidos no balcão — fale com a barbearia.</p>
          </div>
        ))}

      {tab === 'produtos' &&
        (products.length === 0 ? (
          <EmptyState title="Nenhum produto à venda" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {products.map((p) => (
              <Card key={p.id}>
                <strong>{p.name}</strong>
                <p className="muted my-1 text-sm">
                  {p.category}
                  {p.stock <= 0 ? ' · esgotado' : ''}
                </p>
                <p className="text-lg font-extrabold">{formatBRL(p.price)}</p>
              </Card>
            ))}
          </div>
        ))}

      {tab === 'avaliacoes' &&
        (reviews.length === 0 ? (
          <EmptyState title="Ainda sem avaliações" text="Depois do atendimento, avalie em Meus agendamentos." />
        ) : (
          <div className="grid gap-3">
            {reviews.map((r) => (
              <Card key={r.id}>
                <div className="flex items-center justify-between">
                  <strong>{r.clientName}</strong>
                  <span className="flex items-center gap-0.5 text-amber-300">
                    {Array.from({ length: 5 }, (_, i) => (
                      <Star key={i} size={14} className={i < r.rating ? 'fill-amber-300' : 'text-zinc-600'} />
                    ))}
                  </span>
                </div>
                {r.comment && <p className="mt-2 text-sm">{r.comment}</p>}
                <p className="muted mt-1 text-xs">
                  {formatDateBR(r.date)}
                  {professionals.find((p) => p.id === r.professionalId)
                    ? ` · com ${professionals.find((p) => p.id === r.professionalId)!.name}`
                    : ''}
                </p>
              </Card>
            ))}
          </div>
        ))}

      {tab === 'info' && (
        <div className="grid gap-3 md:grid-cols-2">
          <Card>
            <h2 className="mb-3 flex items-center gap-2 font-bold">
              <Clock size={16} /> Horário de funcionamento
            </h2>
            <ul className="space-y-1 text-sm">
              {est.hours.map((h) => (
                <li key={h.day} className="flex justify-between">
                  <span>{h.day}</span>
                  <span className="muted">{h.closed ? 'Fechado' : `${h.open} – ${h.close}`}</span>
                </li>
              ))}
            </ul>
          </Card>
          <Card>
            <h2 className="mb-3 font-bold">Contato</h2>
            <ul className="space-y-2 text-sm">
              {est.address && (
                <li className="flex items-center gap-2">
                  <MapPin size={15} /> {est.address}
                </li>
              )}
              {est.phone && (
                <li className="flex items-center gap-2">
                  <Phone size={15} /> {est.phone}
                </li>
              )}
              {est.instagram && (
                <li className="flex items-center gap-2">
                  <Instagram size={15} /> {est.instagram}
                </li>
              )}
            </ul>
            {est.payments.length > 0 && (
              <p className="muted mt-4 text-sm">Pagamento: {est.payments.join(', ')}</p>
            )}
          </Card>
        </div>
      )}
    </main>
  );
}

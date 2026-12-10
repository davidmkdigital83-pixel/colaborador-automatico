'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { MapPin, Search, Star } from 'lucide-react';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { searchEstablishments, type PublicEstablishment } from '@/lib/public-client';

export default function BuscarPage() {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<PublicEstablishment[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(() => {
      searchEstablishments(q)
        .then((r) => alive && (setResults(r), setError('')))
        .catch((e: Error) => alive && setError(e.message));
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [q]);

  return (
    <main className="mx-auto max-w-4xl p-6">
      <PageHeader title="Encontre uma barbearia" subtitle="Busque pelo nome ou pela cidade e agende online." />
      <div className="relative mb-6">
        <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
        <input
          className="input pl-10"
          placeholder="Ex.: Irecê, Navalha, Barbearia do Zé"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
      </div>

      {error && <p className="mb-4 text-sm text-red-300">{error}</p>}
      {results === null ? (
        <p className="muted text-sm">Buscando…</p>
      ) : results.length === 0 ? (
        <EmptyState title="Nenhuma barbearia encontrada" text="Tente outro nome ou cidade." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {results.map((est) => (
            <Card key={est.id}>
              <div className="flex items-start gap-3">
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#2f9bff] text-lg font-bold text-white">
                  {est.name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')}
                </span>
                <div className="min-w-0">
                  <h2 className="truncate text-lg font-bold">{est.name}</h2>
                  <p className="muted flex items-center gap-1 text-sm">
                    <MapPin size={14} /> {[est.city, est.state].filter(Boolean).join('/') || est.address || '—'}
                  </p>
                  {est.reviewCount > 0 && (
                    <p className="flex items-center gap-1 text-sm text-amber-300">
                      <Star size={14} className="fill-amber-300" /> {est.rating.toFixed(1)}{' '}
                      <span className="muted">({est.reviewCount})</span>
                    </p>
                  )}
                </div>
              </div>
              {est.description && <p className="muted mt-3 line-clamp-2 text-sm">{est.description}</p>}
              <div className="mt-4 flex gap-2">
                <Link href={`/estabelecimento/${est.slug}`} className="btn">
                  Ver barbearia
                </Link>
                <Link href={`/agendar?e=${est.slug}`} className="btn-green">
                  Agendar
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </main>
  );
}

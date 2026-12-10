'use client';

import { authFetch } from '@/lib/public-client';
import { useState } from 'react';
import Link from 'next/link';

/**
 * Botão "Assinar" dos planos da landing.
 * - Plano gratuito: leva ao onboarding, como antes.
 * - Plano pago: chama POST /api/payments/checkout e redireciona para o
 *   checkout hospedado (Mercado Pago / Asaas). Se o pagamento online não
 *   estiver configurado, mostra uma mensagem clara em vez de quebrar.
 */
export default function PlanSubscribeButton({
  planId,
  planName,
  highlight,
}: {
  planId: string;
  planName: string;
  highlight?: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');

  async function subscribe() {
    setLoading(true);
    setNotice('');
    try {
      const res = await authFetch('/api/payments/checkout', {
        method: 'POST',
        body: JSON.stringify({ type: 'plan', planId }),
      });
      if (res.status === 401 || res.status === 403) {
        // Assinatura é da barbearia: primeiro cadastra (ou entra como dono).
        window.location.href = `/onboarding?plano=${encodeURIComponent(planId)}`;
        return;
      }
      const data = (await res.json()) as {
        free?: boolean;
        checkoutUrl?: string;
        error?: string;
        detail?: string;
      };
      if (res.status === 503 || !res.ok) {
        setNotice(
          data.detail ??
            'Pagamento online ainda não configurado. Fale com a barbearia para assinar o plano.',
        );
        return;
      }
      if (data.free || !data.checkoutUrl) {
        window.location.href = '/onboarding';
        return;
      }
      window.location.href = data.checkoutUrl;
    } catch {
      setNotice('Não foi possível iniciar o pagamento. Tente novamente em instantes.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={subscribe}
        disabled={loading}
        className={`mt-6 ${highlight ? 'btn-primary' : 'btn-outline'} w-full disabled:opacity-60`}
      >
        {loading ? 'Abrindo checkout…' : `Assinar ${planName}`}
      </button>
      {notice && (
        <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
          {notice}
        </p>
      )}
    </div>
  );
}

export function PlanFreeButton({ highlight }: { highlight?: boolean }) {
  return (
    <Link href="/onboarding" className={`mt-6 ${highlight ? 'btn-primary' : 'btn-outline'} w-full`}>
      Começar grátis
    </Link>
  );
}

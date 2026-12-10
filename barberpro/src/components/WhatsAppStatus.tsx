// Badge de status do WhatsApp automático — consulta /api/whatsapp/status.
// Quando não configurado, os botões das páginas seguem usando o link wa.me (fallback).
'use client';

import { useEffect, useState } from 'react';

type Status = { configured: boolean; provider: string } | null;

const PROVIDER_LABEL: Record<string, string> = {
  cloud: 'WhatsApp Cloud API',
  evolution: 'Evolution API',
  zapi: 'Z-API',
  none: 'WhatsApp',
};

export default function WhatsAppStatus() {
  const [status, setStatus] = useState<Status>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/whatsapp/status')
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled) setStatus(data);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!status) return null;

  if (status.configured) {
    return (
      <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
        WhatsApp automático ativo ({PROVIDER_LABEL[status.provider] ?? status.provider}) — os
        lembretes podem ser enviados direto pelo sistema.
      </p>
    );
  }

  return (
    <p className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-2 text-sm text-amber-300">
      Envio automático de WhatsApp não configurado — os botões abaixo abrem a conversa no
      WhatsApp (wa.me). Configure as variáveis WHATSAPP_* no .env para enviar direto pelo sistema.
    </p>
  );
}

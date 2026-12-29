'use client';

import { useEffect, useState } from 'react';
import { Check, Save } from 'lucide-react';
import { Card, PageHeader } from '@/components/ui';
import { useDoc } from '@/lib/store';
import { DEFAULT_SETTINGS, type DayHours, type EstablishmentSettings } from '@/lib/settings';
import { btnPrimary, inputCls, labelCls } from '../utils';

const PAYMENT_METHODS = ['Pix', 'Cartão de crédito', 'Cartão de débito', 'Dinheiro', 'Boleto'];


export default function ConfiguracoesPage() {
  const [stored, setStored, loading] = useDoc<EstablishmentSettings>('settings', DEFAULT_SETTINGS);
  const [info, setInfo] = useState(stored.info);
  const [hours, setHours] = useState<DayHours[]>(stored.hours);
  const [payments, setPayments] = useState<string[]>(stored.payments);
  const [description, setDescription] = useState(stored.description);
  const [hydrated, setHydrated] = useState(false);

  // Quando o salvo chega do banco, preenche o formulário uma vez.
  useEffect(() => {
    if (loading || hydrated) return;
    setInfo({ ...DEFAULT_SETTINGS.info, ...stored.info });
    setHours(stored.hours?.length ? stored.hours : DEFAULT_SETTINGS.hours);
    setPayments(stored.payments ?? DEFAULT_SETTINGS.payments);
    setDescription(stored.description ?? '');
    setHydrated(true);
  }, [loading, hydrated, stored]);
  const [saved, setSaved] = useState(false);

  const togglePayment = (method: string) =>
    setPayments((prev) =>
      prev.includes(method) ? prev.filter((m) => m !== method) : [...prev, method],
    );

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setStored({ info, hours, payments, description });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 3000);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Configurações"
        subtitle="Dados do estabelecimento, horários de funcionamento e formas de pagamento aceitas."
      />

      {saved && (
        <p className="flex items-center gap-2 rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          <Check size={16} /> Configurações salvas com sucesso.
        </p>
      )}

      <form onSubmit={save} className="space-y-6">
        <Card>
          <h2 className="mb-4 text-base font-semibold">Dados do estabelecimento</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelCls}>Nome da barbearia *</label>
              <input value={info.name} onChange={(e) => setInfo({ ...info, name: e.target.value })} className={inputCls} required />
            </div>
            <div>
              <label className={labelCls}>Telefone / WhatsApp</label>
              <input value={info.phone} onChange={(e) => setInfo({ ...info, phone: e.target.value })} className={inputCls} placeholder="(00) 00000-0000" />
            </div>
            <div>
              <label className={labelCls}>E-mail</label>
              <input type="email" value={info.email} onChange={(e) => setInfo({ ...info, email: e.target.value })} className={inputCls} placeholder="contato@barbearia.com" />
            </div>
            <div>
              <label className={labelCls}>Instagram</label>
              <input value={info.instagram} onChange={(e) => setInfo({ ...info, instagram: e.target.value })} className={inputCls} placeholder="@barbearia" />
            </div>
            <div className="md:col-span-2">
              <label className={labelCls}>Endereço</label>
              <input value={info.address} onChange={(e) => setInfo({ ...info, address: e.target.value })} className={inputCls} placeholder="Rua, número, bairro, cidade — UF" />
            </div>
          </div>
        </Card>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Horários de funcionamento</h2>
          <ul className="divide-y divide-white/5">
            {hours.map((h, i) => (
              <li key={h.day} className="flex flex-wrap items-center gap-3 py-3">
                <span className="w-24 text-sm font-medium">{h.day}</span>
                <label className="flex items-center gap-2 text-sm text-zinc-300">
                  <input
                    type="checkbox"
                    checked={h.closed}
                    onChange={(e) =>
                      setHours((prev) =>
                        prev.map((x, idx) => (idx === i ? { ...x, closed: e.target.checked } : x)),
                      )
                    }
                    className="h-4 w-4 accent-[#2f9bff]"
                  />
                  Fechado
                </label>
                {!h.closed && (
                  <>
                    <input
                      type="time"
                      value={h.open}
                      onChange={(e) =>
                        setHours((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, open: e.target.value } : x)),
                        )
                      }
                      className={inputCls + ' w-auto'}
                      aria-label={`Abertura ${h.day}`}
                    />
                    <span className="text-sm text-zinc-500">às</span>
                    <input
                      type="time"
                      value={h.close}
                      onChange={(e) =>
                        setHours((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, close: e.target.value } : x)),
                        )
                      }
                      className={inputCls + ' w-auto'}
                      aria-label={`Fechamento ${h.day}`}
                    />
                  </>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <h2 className="mb-4 text-base font-semibold">Formas de pagamento aceitas</h2>
          <div className="flex flex-wrap gap-2">
            {PAYMENT_METHODS.map((method) => (
              <button
                key={method}
                type="button"
                onClick={() => togglePayment(method)}
                className={`rounded-full px-4 py-2 text-sm font-medium ${payments.includes(method) ? 'bg-[#34d399]/20 text-[#34d399]' : 'bg-white/5 text-zinc-400'}`}
              >
                {payments.includes(method) ? '✓ ' : ''}{method}
              </button>
            ))}
          </div>
          {payments.length === 0 && (
            <p className="mt-3 text-sm text-amber-300">Selecione ao menos uma forma de pagamento.</p>
          )}
        </Card>

        <button type="submit" className={btnPrimary}>
          <Save size={16} /> Salvar configurações
        </button>
      </form>
    </div>
  );
}

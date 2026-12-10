'use client';

import { useMemo, useState } from 'react';
import { Gift, Star } from 'lucide-react';
import type { Appointment, Client, Product, Service } from '@/lib/types';
import { useCollection } from '@/lib/store';
import { Badge, Card, PageHeader, Stat } from '@/components/ui';
import { brl, btnPrimary, fmtDate, inputCls, labelCls, todayISO, uid } from '../utils';

type Redemption = { id: string; clientId: string; itemName: string; points: number; date: string };

export default function FidelidadePage() {
  const clients = useCollection<Client>('clients')[0];
  const appointments = useCollection<Appointment>('appointments')[0];
  const services = useCollection<Service>('services')[0];
  const products = useCollection<Product>('products')[0];

  const [redemptions, setRedemptions] = useCollection<Redemption>('redemptions');
  const [redeemForm, setRedeemForm] = useState({ clientId: '', itemRef: '', points: 10 });
  const [notice, setNotice] = useState('');

  const pointsByClient = useMemo(() => {
    const map = new Map<string, number>();
    appointments
      .filter((a) => a.status === 'concluido')
      .forEach((a) => map.set(a.clientId, (map.get(a.clientId) ?? 0) + 1));
    return map;
  }, [appointments]);

  const spentByClient = useMemo(() => {
    const map = new Map<string, number>();
    redemptions.forEach((r) => map.set(r.clientId, (map.get(r.clientId) ?? 0) + r.points));
    return map;
  }, [redemptions]);

  const balance = (clientId: string) =>
    (pointsByClient.get(clientId) ?? 0) - (spentByClient.get(clientId) ?? 0);

  const rows = useMemo(
    () =>
      clients
        .map((c) => ({
          client: c,
          earned: pointsByClient.get(c.id) ?? 0,
          spent: spentByClient.get(c.id) ?? 0,
          balance: balance(c.id),
        }))
        .sort((a, b) => b.balance - a.balance),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [clients, pointsByClient, spentByClient],
  );

  const totalPoints = rows.reduce((s, r) => s + r.balance, 0);

  const redeemCatalog = useMemo(
    () => [
      ...services.map((s) => ({
        ref: `s:${s.id}`,
        name: s.description,
        points: Math.max(5, Math.round(s.price / 5)),
        price: s.price,
      })),
      ...products.map((p) => ({
        ref: `p:${p.id}`,
        name: p.name,
        points: Math.max(5, Math.round(p.price / 5)),
        price: p.price,
      })),
    ],
    [services, products],
  );

  const redeem = (e: React.FormEvent) => {
    e.preventDefault();
    const item = redeemCatalog.find((c) => c.ref === redeemForm.itemRef);
    if (!item || !redeemForm.clientId) return;
    const cost = redeemForm.points;
    if (balance(redeemForm.clientId) < cost) {
      setNotice('Saldo de pontos insuficiente para este resgate.');
      return;
    }
    setRedemptions((prev) => [
      ...prev,
      { id: uid(), clientId: redeemForm.clientId, itemName: item.name, points: cost, date: todayISO() },
    ]);
    setNotice(
      `Resgate registrado: ${item.name} para ${clients.find((c) => c.id === redeemForm.clientId)?.name}.`,
    );
    setRedeemForm({ clientId: '', itemRef: '', points: 10 });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fidelidade"
        subtitle="1 ponto por atendimento concluído. O cliente troca pontos por serviços e produtos."
      />

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3">
        <Stat label="Clientes no programa" value={String(clients.length)} icon={<Star size={18} />} />
        <Stat label="Pontos em circulação" value={String(totalPoints)} icon={<Gift size={18} />} />
        <Stat label="Resgates feitos" value={String(redemptions.length)} />
      </div>

      {notice && (
        <p className="rounded-lg border border-[#34d399]/30 bg-[#34d399]/10 px-4 py-2 text-sm text-[#34d399]">
          {notice}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <Card>
            <h2 className="mb-4 text-base font-semibold">Pontos por cliente</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead>
                  <tr className="text-left text-xs text-zinc-400">
                    <th className="py-2">Cliente</th>
                    <th className="py-2 text-center">Ganhos</th>
                    <th className="py-2 text-center">Resgatados</th>
                    <th className="py-2 text-center">Saldo</th>
                    <th className="py-2 text-center">Nível</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.client.id} className="border-t border-white/5">
                      <td className="py-3 font-medium">{r.client.name}</td>
                      <td className="py-3 text-center">{r.earned}</td>
                      <td className="py-3 text-center">{r.spent}</td>
                      <td className="py-3 text-center font-bold text-[#2f9bff]">{r.balance}</td>
                      <td className="py-3 text-center">
                        {r.balance >= 20 ? (
                          <Badge tone="green">VIP</Badge>
                        ) : r.balance >= 10 ? (
                          <Badge tone="blue">Fiel</Badge>
                        ) : (
                          <Badge tone="gray">Iniciante</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-zinc-500">
              Regra: 1 ponto por atendimento concluído. Níveis: Iniciante (0–9), Fiel (10–19), VIP (20+).
            </p>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <h2 className="mb-4 text-base font-semibold">Resgatar pontos</h2>
            <form onSubmit={redeem} className="space-y-3">
              <div>
                <label className={labelCls}>Cliente *</label>
                <select value={redeemForm.clientId} onChange={(e) => setRedeemForm({ ...redeemForm, clientId: e.target.value })} className={inputCls}>
                  <option value="">Selecione o cliente</option>
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} — {balance(c.id)} pts
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Serviço ou produto *</label>
                <select
                  value={redeemForm.itemRef}
                  onChange={(e) => {
                    const item = redeemCatalog.find((c) => c.ref === e.target.value);
                    setRedeemForm({ ...redeemForm, itemRef: e.target.value, points: item?.points ?? 10 });
                  }}
                  className={inputCls}
                >
                  <option value="">Selecione o prêmio</option>
                  {redeemCatalog.map((c) => (
                    <option key={c.ref} value={c.ref}>
                      {c.name} — {c.points} pts ({brl(c.price)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Pontos do resgate</label>
                <input type="number" min="1" value={redeemForm.points} onChange={(e) => setRedeemForm({ ...redeemForm, points: Number(e.target.value) })} className={inputCls} />
              </div>
              <button type="submit" className={btnPrimary}><Gift size={16} /> Registrar resgate</button>
            </form>
          </Card>

          <Card>
            <h2 className="mb-3 text-base font-semibold">Histórico de resgates</h2>
            {redemptions.length === 0 ? (
              <p className="text-sm text-zinc-500">Nenhum resgate registrado ainda.</p>
            ) : (
              <ul className="space-y-2">
                {redemptions.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2 rounded-lg bg-[#0f0f14] p-3 text-sm">
                    <span>
                      <strong>{clients.find((c) => c.id === r.clientId)?.name}</strong> — {r.itemName}
                      <span className="block text-xs text-zinc-400">{fmtDate(r.date)}</span>
                    </span>
                    <span className="font-bold text-[#2f9bff]">−{r.points} pts</span>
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

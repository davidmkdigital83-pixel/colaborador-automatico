'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { isDemoMode, signOut } from '@/lib/auth';
import { getCurrentEstablishmentId, resetStore, useDoc, useSyncState } from '@/lib/store';
import { DEFAULT_SETTINGS, type EstablishmentSettings } from '@/lib/settings';
import {
  BarChart3,
  Cake,
  CalendarDays,
  Contact,
  Gift,
  LayoutDashboard,
  Megaphone,
  Menu,
  Package,
  Percent,
  Receipt,
  RotateCcw,
  Scissors,
  Settings,
  ShoppingBag,
  Star,
  Boxes,
  Users,
  Wallet,
  MessageSquare,
  X,
  LogOut,
  ExternalLink,
} from 'lucide-react';

const MENU = [
  { label: 'Painel', href: '/painel', icon: LayoutDashboard },
  { label: 'Agenda', href: '/painel/agenda', icon: CalendarDays },
  { label: 'Serviços', href: '/painel/servicos', icon: Scissors },
  { label: 'Profissionais', href: '/painel/profissionais', icon: Users },
  { label: 'Clientes', href: '/painel/clientes', icon: Contact },
  { label: 'Financeiro', href: '/painel/financeiro', icon: Wallet },
  { label: 'Comissões', href: '/painel/comissoes', icon: Percent },
  { label: 'Estoque', href: '/painel/estoque', icon: Boxes },
  { label: 'Comandas', href: '/painel/comandas', icon: Receipt },
  { label: 'Pacotes', href: '/painel/pacotes', icon: Package },
  { label: 'Produtos', href: '/painel/produtos', icon: ShoppingBag },
  { label: 'Fidelidade', href: '/painel/fidelidade', icon: Star },
  { label: 'Promoções', href: '/painel/promocoes', icon: Megaphone },
  { label: 'Aniversariantes', href: '/painel/aniversariantes', icon: Cake },
  { label: 'Retorno', href: '/painel/retorno', icon: RotateCcw },
  { label: 'Relatórios', href: '/painel/relatorios', icon: BarChart3 },
  { label: 'Avaliações', href: '/painel/avaliacoes', icon: MessageSquare },
  { label: 'Configurações', href: '/painel/configuracoes', icon: Settings },
];

export default function PainelLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const demo = isDemoMode();
  const sync = useSyncState();
  const [settings] = useDoc<EstablishmentSettings>('settings', DEFAULT_SETTINGS);
  const shopName = settings.info?.name || (demo ? 'Navalha & Cia (demo)' : 'Minha barbearia');

  // Sem barbearia vinculada à conta, o dono termina o cadastro primeiro.
  useEffect(() => {
    let alive = true;
    getCurrentEstablishmentId().then((id) => {
      if (!alive) return;
      if (!id) router.replace('/onboarding?motivo=sem_barbearia');
      else setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [router]);

  const logout = async () => {
    await signOut();
    resetStore();
    router.replace('/login');
  };

  const footer = (
    <div className="space-y-2 border-t border-white/5 px-5 py-3 text-xs text-zinc-500">
      <p>
        {sync.error ? (
          <span className="text-red-300">{sync.error}</span>
        ) : sync.pending > 0 ? (
          'Salvando…'
        ) : demo ? (
          'Modo demo: dados salvos só neste navegador.'
        ) : (
          'Tudo salvo.'
        )}
      </p>
      <div className="flex items-center justify-between">
        <Link href="/agendar" className="inline-flex items-center gap-1 hover:text-zinc-200" target="_blank">
          <ExternalLink size={13} /> Página de agendamento
        </Link>
        {!demo && (
          <button onClick={logout} className="inline-flex items-center gap-1 hover:text-zinc-200">
            <LogOut size={13} /> Sair
          </button>
        )}
      </div>
    </div>
  );

  const nav = (
    <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
      {MENU.map(({ label, href, icon: Icon }) => {
        const active = pathname === href || (href !== '/painel' && pathname.startsWith(href));
        return (
          <Link
            key={href}
            href={href}
            onClick={() => setOpen(false)}
            className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors ${
              active
                ? 'bg-[#2f9bff]/15 font-semibold text-white'
                : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-100'
            }`}
          >
            <Icon size={18} className={active ? 'text-[#2f9bff]' : ''} />
            {label}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#0f0f14] text-zinc-100">
      {/* Sidebar desktop */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-white/5 bg-[#15151d] lg:flex">
        <div className="flex items-center gap-3 px-5 pb-4 pt-5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#2f9bff] text-white">
            <Scissors size={20} />
          </span>
          <div>
            <p className="text-base font-bold leading-tight">{shopName}</p>
            <p className="text-xs text-zinc-400">Painel do gestor</p>
          </div>
        </div>
        {nav}
        {footer}
      </aside>

      {/* Sidebar mobile */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setOpen(false)}
        />
      )}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-white/5 bg-[#15151d] transition-transform lg:hidden ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between px-5 pb-4 pt-5">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#2f9bff] text-white">
              <Scissors size={20} />
            </span>
            <div>
              <p className="text-base font-bold leading-tight">{shopName}</p>
              <p className="text-xs text-zinc-400">Painel do gestor</p>
            </div>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="rounded-lg p-2 text-zinc-400 hover:bg-white/10"
            aria-label="Fechar menu"
          >
            <X size={20} />
          </button>
        </div>
        {nav}
        {footer}
      </aside>

      {/* Conteúdo */}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-white/5 bg-[#0f0f14]/90 px-4 py-3 backdrop-blur lg:hidden">
          <button
            onClick={() => setOpen(true)}
            className="rounded-lg p-2 text-zinc-300 hover:bg-white/10"
            aria-label="Abrir menu"
          >
            <Menu size={20} />
          </button>
          <span className="flex items-center gap-2 text-sm font-bold">
            <Scissors size={16} className="text-[#2f9bff]" /> {shopName}
          </span>
        </header>
        {sync.error && (
          <div className="border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-sm text-red-200">{sync.error}</div>
        )}
        <main className="mx-auto w-full max-w-7xl p-4 md:p-6">
          {ready ? children : <p className="text-sm text-zinc-400">Carregando…</p>}
        </main>
      </div>
    </div>
  );
}

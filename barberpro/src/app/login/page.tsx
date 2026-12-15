'use client';

import { Suspense, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, PageHeader } from '@/components/ui';
import { demoLogin } from '@/lib/public-client';
import {
  isDemoMode,
  signIn,
  signUp,
  type UserRole,
} from '@/lib/auth';

type Mode = 'login' | 'signup';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const rawNext = params.get('next') ?? '';
  // Só aceita destinos internos (evita redirecionar para outro site).
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/meus-agendamentos';
  const urlError = params.get('error');
  const urlMessage = params.get('message');

  const [role, setRole] = useState<UserRole>('client');
  const [mode, setMode] = useState<Mode>('login');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(
    urlError === 'link_expirado'
      ? 'O link expirou ou já foi usado. Peça um novo link de redefinição.'
      : urlError === 'link_invalido'
        ? 'Link inválido. Tente entrar com e-mail e senha.'
        : '',
  );
  const [info, setInfo] = useState(
    urlMessage === 'senha_atualizada'
      ? 'Senha atualizada! Entre com a nova senha.'
      : urlMessage === 'conta_criada'
        ? 'Conta criada! Confira seu e-mail para confirmar o cadastro.'
        : '',
  );
  const [loading, setLoading] = useState(false);

  const demo = isDemoMode();

  // ---- Fluxo demo (sem Supabase): sessão local, sem senha real ----
  function handleDemoLogin(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (role === 'owner') {
      router.push('/painel');
      return;
    }
    const key = email.trim();
    if (!key || !password) {
      setError('Informe e-mail ou telefone e a senha.');
      return;
    }
    const isEmail = key.includes('@');
    const session = demoLogin(isEmail ? { email: key } : { phone: key });
    if (!session) {
      setError('Cliente não encontrado. Cadastre-se para continuar.');
      return;
    }
    router.push(next);
  }

  function handleDemoSignup(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!name.trim() || !phone.trim() || !email.trim()) {
      setError('Preencha nome completo, celular e e-mail.');
      return;
    }
    if (password.length < 4) {
      setError('A senha precisa ter no mínimo 4 caracteres.');
      return;
    }
    demoLogin({ name, phone, email });
    router.push(next);
  }

  // ---- Fluxo real (Supabase Auth) ----
  async function handleRealLogin(e: FormEvent) {
    e.preventDefault();
    setError('');
    setInfo('');
    if (!email.trim() || !password) {
      setError('Informe e-mail e senha.');
      return;
    }
    setLoading(true);
    const result = await signIn(email, password);
    setLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Não foi possível entrar.');
      return;
    }
    // Dono vai para o painel; cliente segue o destino original.
    const destination = result.role === 'owner' ? '/painel' : next;
    router.push(destination);
    router.refresh();
  }

  async function handleRealSignup(e: FormEvent) {
    e.preventDefault();
    setError('');
    setInfo('');
    if (!name.trim() || !phone.trim() || !email.trim()) {
      setError('Preencha nome completo, celular e e-mail.');
      return;
    }
    if (password.length < 6) {
      setError('A senha precisa ter no mínimo 6 caracteres.');
      return;
    }
    setLoading(true);
    const result = await signUp({
      email,
      password,
      role: 'client',
      fullName: name.trim(),
      phone: phone.trim(),
    });
    setLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Não foi possível criar a conta.');
      return;
    }
    if (result.needsEmailConfirmation) {
      setInfo(
        'Conta criada! Enviamos um link de confirmação para o seu e-mail. Confirme antes de entrar.',
      );
      setMode('login');
      return;
    }
    router.push(next);
    router.refresh();
  }

  function handleLogin(e: FormEvent) {
    if (demo) handleDemoLogin(e);
    else void handleRealLogin(e);
  }

  function handleSignup(e: FormEvent) {
    if (demo) handleDemoSignup(e);
    else void handleRealSignup(e);
  }

  return (
    <main style={{ maxWidth: 440, margin: '0 auto', padding: 24 }}>
      <PageHeader
        title="Entrar"
        subtitle={
          role === 'owner'
            ? 'Acesse o painel da sua barbearia.'
            : 'Acesse sua conta para agendar e acompanhar seus horários.'
        }
      />

      <Card>
        {/* Abas: cliente x dono */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }} role="tablist">
          {(
            [
              { id: 'client', label: 'Sou cliente' },
              { id: 'owner', label: 'Sou dono da barbearia' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={role === tab.id}
              onClick={() => {
                setRole(tab.id);
                setError('');
                setInfo('');
              }}
              className={role === tab.id ? 'btn-primary' : 'btn'}
              style={{ flex: 1 }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {role === 'owner' && mode === 'login' ? (
          <>
            <form onSubmit={handleLogin} style={{ display: 'grid', gap: 12 }}>
              <input
                className="input"
                type="email"
                placeholder="E-mail do dono"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <input
                className="input"
                type="password"
                placeholder="Senha"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button className="btn-primary" type="submit" disabled={loading}>
                {loading ? 'Entrando…' : 'Entrar no painel'}
              </button>
            </form>
            <p style={{ textAlign: 'center', marginTop: 16 }}>
              Ainda não tem barbearia cadastrada?{' '}
              <Link href="/onboarding" style={{ color: '#2f9bff', fontWeight: 700 }}>
                Cadastrar minha barbearia
              </Link>
            </p>
          </>
        ) : (
          <>
            {mode === 'signup' ? (
              <form onSubmit={handleSignup} style={{ display: 'grid', gap: 12 }}>
                <input className="input" placeholder="Nome completo" value={name} onChange={(e) => setName(e.target.value)} />
                <input className="input" placeholder="Celular (WhatsApp)" value={phone} onChange={(e) => setPhone(e.target.value)} />
                <input className="input" type="email" placeholder="E-mail" value={email} onChange={(e) => setEmail(e.target.value)} />
                <input
                  className="input"
                  type="password"
                  placeholder={demo ? 'Senha (mín. 4 caracteres)' : 'Senha (mín. 6 caracteres)'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button className="btn-green" type="submit" disabled={loading}>
                  {loading ? 'Criando conta…' : 'Criar conta'}
                </button>
                <button className="btn" type="button" onClick={() => setMode('login')}>
                  Já tenho conta
                </button>
              </form>
            ) : (
              <form onSubmit={handleLogin} style={{ display: 'grid', gap: 12 }}>
                <input
                  className="input"
                  placeholder="E-mail ou telefone"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <input
                  className="input"
                  type="password"
                  placeholder="Senha"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button className="btn-primary" type="submit" disabled={loading}>
                  {loading ? 'Entrando…' : 'Entrar'}
                </button>
                <p style={{ textAlign: 'center', margin: '4px 0 0' }}>
                  <Link href="/auth/reset" style={{ color: '#2f9bff', fontWeight: 700 }}>
                    Esqueci minha senha
                  </Link>
                </p>
              </form>
            )}

            {mode !== 'signup' && (
              <p style={{ textAlign: 'center' }}>
                Ainda não tem conta?{' '}
                <button
                  onClick={() => {
                    setMode('signup');
                    setError('');
                    setInfo('');
                  }}
                  style={{ all: 'unset', cursor: 'pointer', color: '#2f9bff', fontWeight: 700 }}
                >
                  Cadastre-se
                </button>
              </p>
            )}
          </>
        )}

        {demo && (
          <p style={{ color: '#9aa0b0', fontSize: 13, textAlign: 'center', margin: '16px 0 0' }}>
            Modo demonstração — sem Supabase configurado.
          </p>
        )}
        {error && <p style={{ color: '#f87171', margin: '12px 0 0' }}>{error}</p>}
        {info && <p style={{ color: '#34d399', margin: '12px 0 0' }}>{info}</p>}
      </Card>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

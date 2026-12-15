'use client';

import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Card, PageHeader } from '@/components/ui';
import { getSupabaseBrowser, updatePassword } from '@/lib/auth';

/**
 * Nova senha — destino do link de recuperação.
 * O fluxo é: e-mail de reset → /auth/callback?next=/auth/update-password
 * (o callback troca o code por sessão) → esta página, já com sessão
 * ativa, permite definir a nova senha.
 */
function UpdatePasswordForm() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [hasSession, setHasSession] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseBrowser();
    if (!supabase) {
      setChecking(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setHasSession(Boolean(data.session));
      setChecking(false);
    });
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (password.length < 6) {
      setError('A senha precisa ter no mínimo 6 caracteres.');
      return;
    }
    if (password !== confirm) {
      setError('As senhas não coincidem.');
      return;
    }
    setLoading(true);
    const result = await updatePassword(password);
    setLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Não foi possível atualizar a senha.');
      return;
    }
    router.push('/login?message=senha_atualizada');
  }

  if (checking) return null;

  return (
    <main style={{ maxWidth: 440, margin: '0 auto', padding: 24 }}>
      <PageHeader
        title="Criar nova senha"
        subtitle="Escolha uma senha nova para a sua conta."
      />
      <Card>
        {!hasSession ? (
          <>
            <p style={{ marginTop: 0 }}>
              Este link expirou ou já foi usado. Peça um novo link de
              redefinição.
            </p>
            <button className="btn-primary" type="button" onClick={() => router.push('/auth/reset')} style={{ width: '100%' }}>
              Pedir novo link
            </button>
          </>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
            <input
              className="input"
              type="password"
              placeholder="Nova senha (mín. 6 caracteres)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <input
              className="input"
              type="password"
              placeholder="Confirme a nova senha"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
            <button className="btn-primary" type="submit" disabled={loading}>
              {loading ? 'Salvando…' : 'Salvar nova senha'}
            </button>
          </form>
        )}
        {error && <p style={{ color: '#f87171', margin: '12px 0 0' }}>{error}</p>}
      </Card>
    </main>
  );
}

export default function UpdatePasswordPage() {
  return (
    <Suspense>
      <UpdatePasswordForm />
    </Suspense>
  );
}

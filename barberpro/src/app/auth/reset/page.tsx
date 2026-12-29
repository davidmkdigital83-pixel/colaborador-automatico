'use client';

import { Suspense, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Card, PageHeader } from '@/components/ui';
import { isDemoMode, resetPassword } from '@/lib/auth';

function ResetForm() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!email.trim()) {
      setError('Informe o e-mail cadastrado.');
      return;
    }
    if (isDemoMode()) {
      // Sem Supabase não há e-mail para enviar; mantém a mensagem
      // genérica (não revela se a conta existe).
      setSent(true);
      return;
    }
    setLoading(true);
    const result = await resetPassword(email);
    setLoading(false);
    if (!result.ok) {
      setError(result.error ?? 'Não foi possível enviar o e-mail.');
      return;
    }
    setSent(true);
  }

  return (
    <main style={{ maxWidth: 440, margin: '0 auto', padding: 24 }}>
      <PageHeader
        title="Esqueci minha senha"
        subtitle="Enviaremos um link para você criar uma nova senha."
      />
      <Card>
        {sent ? (
          <>
            <p style={{ marginTop: 0 }}>
              Se houver uma conta com o e-mail <strong>{email.trim()}</strong>,
              você receberá o link de redefinição em instantes. Confira
              também a caixa de spam.
            </p>
            <button className="btn" type="button" onClick={() => router.push('/login')} style={{ width: '100%' }}>
              Voltar ao login
            </button>
          </>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
            <input
              className="input"
              type="email"
              placeholder="E-mail cadastrado"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <button className="btn-primary" type="submit" disabled={loading}>
              {loading ? 'Enviando…' : 'Enviar link de redefinição'}
            </button>
            <button className="btn" type="button" onClick={() => router.push('/login')}>
              Voltar ao login
            </button>
          </form>
        )}
        {error && <p style={{ color: '#f87171', margin: '12px 0 0' }}>{error}</p>}
      </Card>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetForm />
    </Suspense>
  );
}

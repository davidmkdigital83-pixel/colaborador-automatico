// Autenticação real com Supabase Auth — BarberPro.
//
// Este módulo concentra os helpers de auth usados no cliente (browser) e
// no servidor (Server Components / Route Handlers / middleware).
//
// Modos de operação:
// - Supabase configurado (NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY
//   preenchidas e NEXT_PUBLIC_DEMO_MODE != 'true'): auth real via Supabase.
// - Caso contrário: modo demo — as páginas caem de volta para o fluxo de
//   localStorage já existente (nada quebra sem Supabase).
//
// ============================================================
// COMO O `establishment_id` VAI PARAR NO JWT (para o RLS)
// ============================================================
// As políticas de RLS de `supabase/migrations/0001_init.sql` leem a claim
// `establishment_id` do JWT:
//
//   establishment_id::text = (auth.jwt() ->> 'establishment_id')
//
// O Supabase Auth inclui **todo o `app_metadata` do usuário** dentro do
// JWT automaticamente, no topo do payload. Ou seja: basta gravar
// `app_metadata.establishment_id` no usuário que o JWT passa a carregar
// a claim — nenhum código de aplicação precisa injetar nada no token.
//
// Existem duas formas de gravar esse `app_metadata`:
//
// 1) Via Admin API (o que este projeto usa — ver `src/lib/supabase-admin.ts`
//    e `src/app/api/onboarding/route.ts`):
//      supabaseAdmin.auth.admin.updateUserById(userId, {
//        app_metadata: { role: 'owner', establishment_id: '<uuid>' },
//      })
//    O `app_metadata` só pode ser escrito com a service_role key (nunca
//    pelo cliente). Depois da gravação, o usuário precisa de um novo
//    access token (novo login ou `refreshSession`) para o JWT passar a
//    trazer a claim.
//
// 2) Via Auth Hook "Custom Access Token" (alternativa, sem Admin API):
//    no Dashboard do Supabase (Authentication → Hooks), ative o hook
//    "Custom Access Token" apontando para uma função Postgres que faz:
//      select jsonb_set(
//        coalesce(claims, '{}'::jsonb),
//        '{establishment_id}',
//        to_jsonb((select establishment_id from public.owner_profiles
//                  where user_id = (claims ->> 'sub')::uuid))
//      ) ...
//    Nesse modelo a claim é injetada a cada emissão de token, direto do
//    banco. Se um dia migrar para o hook, basta remover a escrita via
//    Admin API — o restante do código (leitura da claim) não muda.
//
// IMPORTANTE: `user_metadata` (editável pelo próprio usuário) NÃO é
// confiável para RLS — ele também vai para o JWT, mas o usuário pode
// alterá-lo. Por isso o RLS deve ler apenas o `app_metadata`.
// `getEstablishmentIdFromSession()` abaixo lê `app_metadata` primeiro e
// só usa `user_metadata` como fallback de leitura (nunca como fonte de
// autorização no banco — o banco só confia no JWT, que espelha o
// `app_metadata`).
// ============================================================

import { createBrowserClient } from '@supabase/ssr';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import { isSupabaseConfigured } from './supabase';

export type UserRole = 'owner' | 'client';

export interface AuthUser {
  id: string;
  email: string | undefined;
  role: UserRole | null;
  establishmentId: string | null;
  fullName: string | null;
}

/** Modo demo: sem Supabase configurado ou flag explícita. */
export function isDemoMode(): boolean {
  return process.env.NEXT_PUBLIC_DEMO_MODE === 'true' || !isSupabaseConfigured();
}

// ------------------------------------------------------------------
// Cliente browser (singleton) — componentes 'use client'
// ------------------------------------------------------------------

let browserClient: SupabaseClient | null = null;

/** Cliente Supabase para o browser. Retorna `null` no modo demo. */
export function getSupabaseBrowser(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (browserClient) return browserClient;
  browserClient = createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
  );
  return browserClient;
}

// ------------------------------------------------------------------
// Sessão / claims (leitura pura — sem next/headers, seguro no browser)
// ------------------------------------------------------------------

/**
 * Lê o `establishment_id` da sessão.
 *
 * Ordem de leitura:
 *  1. `user.app_metadata.establishment_id` — fonte oficial; é o que o
 *     Supabase coloca no JWT e o que o RLS usa. Gravado via Admin API
 *     (service role) no cadastro do dono — ver `src/app/api/onboarding/route.ts`.
 *  2. `user.user_metadata.establishment_id` — fallback de leitura
 *     apenas (ex.: cadastro de cliente, gravado no signUp). Nunca usar
 *     como fonte de autorização no banco.
 */
export function getEstablishmentIdFromSession(
  session: Session | null,
): string | null {
  const user = session?.user;
  if (!user) return null;
  const fromApp = (user.app_metadata as Record<string, unknown> | undefined)
    ?.establishment_id;
  if (typeof fromApp === 'string' && fromApp) return fromApp;
  const fromUser = (user.user_metadata as Record<string, unknown> | undefined)
    ?.establishment_id;
  if (typeof fromUser === 'string' && fromUser) return fromUser;
  return null;
}

/** Papel do usuário a partir dos metadados (app_metadata tem precedência). */
export function getRoleFromUser(user: User | null): UserRole | null {
  if (!user) return null;
  const role =
    (user.app_metadata as Record<string, unknown> | undefined)?.role ??
    (user.user_metadata as Record<string, unknown> | undefined)?.role;
  return role === 'owner' || role === 'client' ? role : null;
}

// Os helpers de servidor (getSupabaseServer, getSession, getAuthUser,
// getEstablishmentId) vivem em `./auth-server` — este arquivo não pode
// importar `next/headers`, pois é usado por componentes 'use client'.

// ------------------------------------------------------------------
// Ações de auth (browser)
// ------------------------------------------------------------------

export interface SignUpInput {
  email: string;
  password: string;
  role: UserRole;
  /** Nome exibido do usuário. */
  fullName?: string;
  /**
   * Id do estabelecimento ao qual o usuário pertence.
   * - Dono: o id criado no onboarding (gravado depois no app_metadata
   *   pela rota /api/onboarding — o signUp sozinho não consegue gravar
   *   app_metadata).
   * - Cliente: o estabelecimento onde ele agenda (opcional).
   */
  establishmentId?: string;
  /** Telefone (vai para user_metadata). */
  phone?: string;
}

export interface AuthResult {
  ok: boolean;
  /** true quando o Supabase exige confirmação de e-mail antes do login. */
  needsEmailConfirmation?: boolean;
  error?: string;
}

function friendlyError(message: string): string {
  if (/invalid login credentials/i.test(message)) return 'E-mail ou senha incorretos.';
  if (/email not confirmed/i.test(message))
    return 'Confirme seu e-mail antes de entrar — enviamos um link para você.';
  if (/user already registered|already exists/i.test(message))
    return 'Já existe uma conta com esse e-mail. Tente entrar.';
  if (/password should be at least/i.test(message))
    return 'A senha precisa ter no mínimo 6 caracteres.';
  if (/invalid email/i.test(message)) return 'Informe um e-mail válido.';
  if (/too many requests|rate limit/i.test(message))
    return 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';
  return message || 'Não foi possível completar a ação. Tente novamente.';
}

/**
 * Login com e-mail e senha. Retorna a role para decidir o destino
 * (dono → /painel, cliente → fluxo de agendamento).
 */
export async function signIn(
  email: string,
  password: string,
): Promise<AuthResult & { role?: UserRole | null; establishmentId?: string | null }> {
  const supabase = getSupabaseBrowser();
  if (!supabase) return { ok: false, error: 'Supabase não configurado (modo demo).' };
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  return {
    ok: true,
    role: getRoleFromUser(data.user),
    establishmentId: getEstablishmentIdFromSession(data.session),
  };
}

/**
 * Cadastro de conta Auth.
 * - `role: 'owner'`: dono da barbearia (o establishment é criado no
 *   onboarding e o claim vai para o app_metadata via /api/onboarding).
 * - `role: 'client'`: cliente que agenda (establishment_id opcional em
 *   user_metadata, só para leitura no app).
 */
export async function signUp(input: SignUpInput): Promise<
  AuthResult & { userId?: string }
> {
  const supabase = getSupabaseBrowser();
  if (!supabase) return { ok: false, error: 'Supabase não configurado (modo demo).' };
  const { data, error } = await supabase.auth.signUp({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      data: {
        role: input.role,
        full_name: input.fullName ?? '',
        phone: input.phone ?? '',
        // user_metadata: leitura no app apenas; a fonte de verdade para
        // o RLS é o app_metadata, gravado depois via Admin API.
        establishment_id: input.establishmentId ?? null,
      },
      emailRedirectTo: `${window.location.origin}/auth/callback`,
    },
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  return {
    ok: true,
    userId: data.user?.id,
    // Sem sessão imediata = confirmação de e-mail ativa no projeto.
    needsEmailConfirmation: !data.session,
  };
}

/** Encerra a sessão no browser. */
export async function signOut(): Promise<void> {
  const supabase = getSupabaseBrowser();
  if (!supabase) return;
  await supabase.auth.signOut();
}

/** Envia o e-mail de redefinição de senha. */
export async function resetPassword(email: string): Promise<AuthResult> {
  const supabase = getSupabaseBrowser();
  if (!supabase) return { ok: false, error: 'Supabase não configurado (modo demo).' };
  const { error } = await supabase.auth.resetPasswordForEmail(
    email.trim().toLowerCase(),
    {
      // O link leva ao callback, que troca o code por sessão e desvia
      // para a tela de nova senha.
      redirectTo: `${window.location.origin}/auth/callback?next=/auth/update-password`,
    },
  );
  if (error) return { ok: false, error: friendlyError(error.message) };
  return { ok: true };
}

/** Define a nova senha (usuário já autenticado via link de recuperação). */
export async function updatePassword(newPassword: string): Promise<AuthResult> {
  const supabase = getSupabaseBrowser();
  if (!supabase) return { ok: false, error: 'Supabase não configurado (modo demo).' };
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) return { ok: false, error: friendlyError(error.message) };
  return { ok: true };
}

// Helpers de auth SOMENTE para o servidor (Server Components e Route
// Handlers). NÃO importar este módulo em componentes 'use client' — ele
// usa `next/headers` e quebra o bundle do browser.
//
// Para os helpers compartilhados (leitura de claims, actions do browser),
// ver `./auth`.

import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { cookies } from 'next/headers';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { isSupabaseConfigured } from './supabase';
import {
  getEstablishmentIdFromSession,
  getRoleFromUser,
  type AuthUser,
} from './auth';

/**
 * Cliente Supabase para o servidor, com cookies lidos/gravados via
 * `next/headers`. Retorna `null` no modo demo.
 * Em Route Handlers que precisam *gravar* cookies (ex.: callback de
 * OAuth / troca de code por sessão), passe o `NextResponse` que será
 * devolvido — ver `src/app/auth/callback/route.ts`.
 */
export function getSupabaseServer(responseCookies?: {
  set: (name: string, value: string, options: CookieOptions) => void;
}): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  const cookieStore = cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
          // Em Server Components puros não dá para gravar cookies; o
          // middleware faz o refresh da sessão nesses casos.
          if (responseCookies) {
            cookiesToSet.forEach(({ name, value, options }) =>
              responseCookies.set(name, value, options),
            );
          }
        },
      },
    },
  );
}

/** Sessão atual no servidor (null no modo demo ou sem sessão). */
export async function getSession(): Promise<Session | null> {
  const supabase = getSupabaseServer();
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session;
}

/** Usuário autenticado no servidor, normalizado. */
export async function getAuthUser(): Promise<AuthUser | null> {
  const session = await getSession();
  if (!session) return null;
  const { user } = session;
  return {
    id: user.id,
    email: user.email,
    role: getRoleFromUser(user),
    establishmentId: getEstablishmentIdFromSession(session),
    fullName:
      typeof (user.user_metadata as Record<string, unknown> | undefined)
        ?.full_name === 'string'
        ? ((user.user_metadata as Record<string, unknown>).full_name as string)
        : null,
  };
}

/** `establishment_id` do usuário logado (servidor). Null sem sessão. */
export async function getEstablishmentId(): Promise<string | null> {
  const session = await getSession();
  return getEstablishmentIdFromSession(session);
}

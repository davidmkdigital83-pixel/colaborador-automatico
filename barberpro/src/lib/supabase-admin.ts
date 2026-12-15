// Cliente Supabase com service_role — SOMENTE NO SERVIDOR.
//
// A service_role key ignora o RLS e pode escrever `app_metadata` de
// qualquer usuário. Por isso:
//  - NUNCA importe este módulo em componente cliente ('use client').
//  - NUNCA exponha SUPABASE_SERVICE_ROLE_KEY com prefixo NEXT_PUBLIC_.
//  - Use apenas em Route Handlers / Server Actions, com as verificações
//    de identidade que cada rota exigir.
//
// Uso neste projeto: `src/app/api/onboarding/route.ts` cria o
// establishment do dono recém-cadastrado e grava o claim
// `app_metadata.establishment_id` — é isso que faz o JWT passar a
// carregar o `establishment_id` exigido pelas políticas de RLS
// (ver o comentário no topo de `src/lib/auth.ts`).

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/** Cliente admin (service role). Null se URL ou service key ausentes. */
export function getSupabaseAdmin(): SupabaseClient | null {
  // Defesa extra: se por engano for chamado no browser, não há chave
  // disponível mesmo — falha fechado em vez de vazar qualquer coisa.
  if (typeof window !== 'undefined') return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

// Cliente Supabase — null-safe: sem variáveis de ambiente, o app segue no modo demo (localStorage).
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export function isSupabaseConfigured(): boolean {
  return Boolean(url && anonKey);
}

/** Modo demo explícito via flag (mesmo com Supabase configurado). */
export function isDemoModeEnabled(): boolean {
  return process.env.NEXT_PUBLIC_DEMO_MODE === 'true';
}

/**
 * Cliente público (anon key) — singleton, null-safe.
 * Use `getSupabaseBrowser()` de `@/lib/auth` (via @supabase/ssr, com
 * cookies) quando precisar de sessão persistida entre cliente/servidor;
 * este cliente direto serve para leituras públicas sem sessão.
 */
export const supabase: SupabaseClient | null = isSupabaseConfigured()
  ? createClient(url as string, anonKey as string)
  : null;

/** Alias explícito do cliente browser público (null no modo demo). */
export function getSupabaseBrowserClient(): SupabaseClient | null {
  return supabase;
}

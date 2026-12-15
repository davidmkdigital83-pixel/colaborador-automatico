// Callback do Supabase Auth — troca o `code` da URL por uma sessão.
//
// Fluxos que passam por aqui:
//  - Confirmação de e-mail (cadastro de dono/cliente)
//  - Recuperação de senha (com ?next=/auth/update-password)
//  - Login social (quando habilitado)
//
// O Supabase redireciona para cá com `?code=...`. A troca por sessão
// grava os cookies HttpOnly via @supabase/ssr, e o middleware passa a
// reconhecer o usuário nas rotas protegidas.

import { NextResponse, type NextRequest } from 'next/server';
import { getSupabaseServer } from '@/lib/auth-server';

export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get('code');
  // Destino após o login; por padrão o painel do dono.
  const rawNext = searchParams.get('next') ?? '/painel';
  // Só destinos internos: `//site.com` ou URL absoluta levariam para fora.
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/painel';

  if (!code) {
    return NextResponse.redirect(new URL('/login?error=link_invalido', origin));
  }

  const response = NextResponse.redirect(new URL(next, origin));
  const supabase = getSupabaseServer(response.cookies);

  if (!supabase) {
    // Modo demo: sem Supabase não há sessão para trocar.
    return NextResponse.redirect(new URL('/login', origin));
  }

  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    const loginUrl = new URL('/login', origin);
    loginUrl.searchParams.set('error', 'link_expirado');
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

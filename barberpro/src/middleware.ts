// Middleware de autenticação — protege /painel/* e /meus-agendamentos.
//
// Sem sessão válida, redireciona para /login?next=<rota original>.
// No modo demo (Supabase não configurado ou NEXT_PUBLIC_DEMO_MODE=true),
// o middleware deixa passar — o fluxo demo de localStorage continua
// valendo e nada quebra em desenvolvimento sem Supabase.
//
// O middleware também renova a sessão (refresh do access token) a cada
// request nas rotas protegidas, via @supabase/ssr.

import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

const PROTECTED_PREFIXES = ['/painel', '/meus-agendamentos'];

function isProtected(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (!isProtected(pathname)) return NextResponse.next();

  // Modo demo: sem Supabase, não há sessão para validar.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey || process.env.NEXT_PUBLIC_DEMO_MODE === 'true') {
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
        // O response precisa ser recriado para carregar os cookies novos.
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      },
    },
  });

  // getUser() valida o token junto ao Supabase Auth (não confia só no
  // cookie) e de quebra renova a sessão quando o token está perto de expirar.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', pathname);
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

export const config = {
  matcher: ['/painel/:path*', '/meus-agendamentos/:path*'],
};

// Rota de onboarding do dono (server-only).
//
// Chamado pelo `finish()` de `/onboarding` após o signUp do dono.
// Faz, com a service_role key (ignora o RLS):
//  1. Confere que o usuário existe, tem role 'owner' e ainda não tem
//     establishment vinculado (evita vincular o mesmo usuário duas vezes
//     ou sequestrar o claim de outro usuário).
//  2. Cria a linha em `public.establishments` com os dados do passo 1/2.
//  3. Cria os serviços (passo 3) e profissionais (passo 4) vinculados.
//  4. Grava `app_metadata: { role: 'owner', establishment_id }` no
//     usuário via Admin API — é isso que coloca o `establishment_id` no
//     JWT e libera o RLS (ver comentário no topo de `src/lib/auth.ts`).
//
// Segurança: a rota aceita o `userId` devolvido pelo signUp. Como o
// signUp pode não deixar sessão ativa (confirmação de e-mail ligada),
// aceitamos também o `accessToken` da sessão quando houver, e validamos
// o usuário com ele. Em produção, o ideal é só concluir o onboarding
// depois da confirmação de e-mail (sessão válida obrigatória); o
// fallback por userId existe para não travar o fluxo quando a
// confirmação está desligada no projeto Supabase.

import { NextResponse, type NextRequest } from 'next/server';
import { randomUUID } from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase-admin';

interface OnboardingService {
  description: string;
  price: string;
  duration: string;
}

interface OnboardingProfessional {
  name: string;
  specialty: string;
}

interface OnboardingBody {
  userId: string;
  accessToken?: string;
  establishment: {
    name: string;
    phone: string;
    cep: string;
    address: string;
    city: string;
    state: string;
    segments: string[];
  };
  services: OnboardingService[];
  professionals: OnboardingProfessional[];
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 60);
}

export async function POST(request: NextRequest) {
  const admin = getSupabaseAdmin();
  if (!admin) {
    return NextResponse.json(
      { error: 'Supabase não configurado no servidor.' },
      { status: 503 },
    );
  }

  let body: OnboardingBody;
  try {
    body = (await request.json()) as OnboardingBody;
  } catch {
    return NextResponse.json({ error: 'Corpo inválido.' }, { status: 400 });
  }

  const { userId, accessToken, establishment, services, professionals } = body;
  if (!userId || !establishment?.name?.trim()) {
    return NextResponse.json(
      { error: 'userId e nome da barbearia são obrigatórios.' },
      { status: 400 },
    );
  }

  // 1) Verifica o usuário. Com access token, valida a sessão; sem ele,
  //    confere o usuário pelo id (caso da confirmação de e-mail ligada).
  if (accessToken) {
    const { data, error } = await admin.auth.getUser(accessToken);
    if (error || !data.user || data.user.id !== userId) {
      return NextResponse.json({ error: 'Sessão inválida.' }, { status: 401 });
    }
  }
  const { data: userData, error: userError } =
    await admin.auth.admin.getUserById(userId);
  if (userError || !userData.user) {
    return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
  }
  const user = userData.user;
  if (!accessToken) {
    // Sem sessão (confirmação de e-mail ligada): só aceita conta recém-criada
    // e ainda não confirmada — evita que alguém vincule uma barbearia a uma
    // conta antiga só sabendo o id dela.
    const ageMs = Date.now() - new Date(user.created_at).getTime();
    if (user.email_confirmed_at || ageMs > 60 * 60 * 1000) {
      return NextResponse.json(
        { error: 'Entre na sua conta para concluir o cadastro da barbearia.' },
        { status: 401 },
      );
    }
  }
  const meta = user.app_metadata as Record<string, unknown>;
  if (meta?.role && meta.role !== 'owner') {
    return NextResponse.json(
      { error: 'Este usuário não é dono de barbearia.' },
      { status: 403 },
    );
  }
  if (typeof meta?.establishment_id === 'string' && meta.establishment_id) {
    // Onboarding já concluído antes: devolve o vínculo existente.
    return NextResponse.json({
      establishmentId: meta.establishment_id,
      alreadyLinked: true,
    });
  }

  // 2) Cria o establishment.
  const slugBase = slugify(establishment.name) || 'barbearia';
  const slug = `${slugBase}-${userId.slice(0, 8)}`;
  const { data: est, error: estError } = await admin
    .from('establishments')
    .insert({
      name: establishment.name.trim(),
      slug,
      phone: establishment.phone || null,
      email: user.email ?? null,
      address: establishment.address || null,
      city: establishment.city || null,
      state: establishment.state || null,
      cep: establishment.cep || null,
      segments: establishment.segments ?? [],
      plan: 'solo',
    })
    .select('id')
    .single();

  if (estError || !est) {
    return NextResponse.json(
      { error: `Não foi possível criar a barbearia: ${estError?.message ?? 'erro desconhecido'}` },
      { status: 500 },
    );
  }
  const establishmentId = est.id as string;

  // 3) Serviços, profissionais e configurações vão para `records`, o
  //    mesmo armazenamento que o painel usa (migration 0003). Falha aqui
  //    não desfaz o establishment: o dono pode cadastrar depois no painel.
  const COLORS = ['#2f9bff', '#34d399', '#f59e0b', '#a78bfa', '#f472b6', '#22d3ee'];
  const serviceItems = (services ?? [])
    .filter((s) => s.description?.trim())
    .map((s, i) => {
      const name = s.description.trim().slice(0, 120);
      const duration = Number(s.duration) || 30;
      return {
        id: randomUUID(),
        name,
        description: name,
        price: Number(String(s.price).replace(',', '.')) || 0,
        durationMin: duration,
        duration,
        category: '',
        color: COLORS[i % COLORS.length],
      };
    });
  const allServiceIds = serviceItems.map((s) => s.id);
  const weekDays = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
  const proItems = (professionals ?? [])
    .filter((p) => p.name?.trim())
    .map((p) => {
      const name = p.name.trim().slice(0, 120);
      return {
        id: randomUUID(),
        name,
        phone: '',
        specialty: p.specialty?.trim() || '',
        photoInitials: name
          .split(' ')
          .filter(Boolean)
          .slice(0, 2)
          .map((w) => w[0]!.toUpperCase())
          .join(''),
        commissionPct: 40,
        commission: 40,
        serviceIds: allServiceIds,
        services: allServiceIds,
        permissions: ['agenda'],
        workHours: weekDays.map((day) => ({ day, start: '08:00', end: '19:00' })),
        workDays: weekDays,
        workStart: '08:00',
        workEnd: '19:00',
      };
    });
  const settingsDoc = {
    id: 'settings',
    value: {
      info: {
        name: establishment.name.trim(),
        phone: establishment.phone || '',
        email: user.email ?? '',
        instagram: '',
        address: [establishment.address, establishment.city && `${establishment.city}/${establishment.state}`]
          .filter(Boolean)
          .join(' — '),
      },
      hours: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'].map((day) => ({
        day,
        open: '08:00',
        close: day === 'Sábado' ? '17:00' : '19:00',
        closed: day === 'Domingo',
      })),
      payments: ['Pix', 'Cartão de crédito', 'Cartão de débito', 'Dinheiro'],
      description: '',
    },
  };
  const rows = [
    ...serviceItems.map(({ id, ...data }) => ({ establishment_id: establishmentId, collection: 'services', id, data })),
    ...proItems.map(({ id, ...data }) => ({ establishment_id: establishmentId, collection: 'professionals', id, data })),
    { establishment_id: establishmentId, collection: 'docs', id: 'settings', data: { value: settingsDoc.value } },
  ];
  const { error: recordsError } = await admin.from('records').insert(rows);
  if (recordsError) {
    console.error('[onboarding] falha ao gravar serviços/profissionais:', recordsError.message);
  }

  // 4) Grava o claim no app_metadata → passa a ir no JWT → RLS libera.
  const { error: claimError } = await admin.auth.admin.updateUserById(userId, {
    app_metadata: { role: 'owner', establishment_id: establishmentId },
  });
  if (claimError) {
    return NextResponse.json(
      {
        error: `Barbearia criada, mas não foi possível vincular o usuário: ${claimError.message}`,
        establishmentId,
      },
      { status: 500 },
    );
  }

  return NextResponse.json({ establishmentId });
}

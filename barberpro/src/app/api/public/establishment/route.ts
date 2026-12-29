// GET /api/public/establishment?slug= — dados públicos de uma barbearia.
import { errorResponse, getPublicBundle } from '@/lib/public-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const slug = new URL(req.url).searchParams.get('slug') ?? '';
    if (!slug) return Response.json({ error: 'Informe a barbearia.' }, { status: 400 });
    return Response.json(await getPublicBundle(slug));
  } catch (err) {
    return errorResponse(err);
  }
}

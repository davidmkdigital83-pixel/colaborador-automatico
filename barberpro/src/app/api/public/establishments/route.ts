// GET /api/public/establishments?q= — busca de barbearias por nome ou cidade.
import { errorResponse, searchEstablishments } from '@/lib/public-server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const q = new URL(req.url).searchParams.get('q') ?? '';
    return Response.json({ establishments: await searchEstablishments(q.slice(0, 80)) });
  } catch (err) {
    return errorResponse(err);
  }
}

// GET /api/whatsapp/status — informa se o envio automático de WhatsApp está configurado.
// Não expõe nenhuma credencial, só o provedor selecionado e um booleano.
import { NextResponse } from 'next/server';
import { getWhatsAppProvider, isWhatsAppConfigured } from '@/lib/whatsapp';

export const runtime = 'nodejs';

export async function GET() {
  return NextResponse.json({
    configured: isWhatsAppConfigured(),
    provider: getWhatsAppProvider(),
  });
}

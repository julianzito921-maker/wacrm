import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { retirarConexion } from '@/lib/messaging/retiro';

/**
 * POST /api/connections/:id/retirar — retira un número baneado (botón
 * «Retirar número» de Conexiones). Para Botcake y D-API, que no avisan
 * del baneo; los números de Meta también se retiran solos en el cron de
 * calidad. Archiva, no borra. Solo admins y solo de su cuenta.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const ctx = await requireRole('admin');
    const { data } = await supabaseAdmin()
      .from('whatsapp_connections')
      .select('id')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    const resumen = await retirarConexion(id, 'Retirado a mano desde Conexiones (número baneado)');
    return NextResponse.json({ resumen });
  } catch (err) {
    return toErrorResponse(err);
  }
}

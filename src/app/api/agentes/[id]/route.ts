import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { filaDeAgente, normalizarAgente } from '@/lib/agentes/tipos';

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/agentes/:id */
export async function GET(_request: Request, context: Ctx) {
  try {
    const { id } = await context.params;
    const ctx = await requireRole('agent');
    const { data } = await ctx.supabase
      .from('ai_agents')
      .select('*')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    return NextResponse.json({ agente: normalizarAgente(data as Record<string, unknown>) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** PATCH /api/agentes/:id — guarda el agente completo (admin). */
export async function PATCH(request: Request, context: Ctx) {
  try {
    const { id } = await context.params;
    const ctx = await requireRole('admin');
    const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const agente = normalizarAgente({ ...body, id, account_id: ctx.accountId });
    if (agente.is_default) {
      await ctx.supabase
        .from('ai_agents')
        .update({ is_default: false })
        .eq('account_id', ctx.accountId)
        .neq('id', id);
    }
    const { data, error } = await ctx.supabase
      .from('ai_agents')
      .update(filaDeAgente(agente))
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    return NextResponse.json({ agente: normalizarAgente(data as Record<string, unknown>) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** DELETE /api/agentes/:id — las conversaciones que lo tenían pasan al predeterminado. */
export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { id } = await context.params;
    const ctx = await requireRole('admin');
    const { data, error } = await ctx.supabase
      .from('ai_agents')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 });
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

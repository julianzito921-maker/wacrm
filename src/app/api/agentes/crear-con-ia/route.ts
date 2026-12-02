import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { armarAgenteConIa } from '@/lib/agentes/crear-con-ia';
import { filaDeAgente, normalizarAgente } from '@/lib/agentes/tipos';

export const maxDuration = 60;

/**
 * POST /api/agentes/crear-con-ia — «Crear con IA»: arma el agente con el
 * flujo, la etiqueta, el sitio y lo que escriba el dueño, y lo guarda
 * APAGADO para revisarlo. Body: {interno, sitio?, flujo_id?, etiqueta?, extra?}
 */
export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin');
    const limit = checkRateLimit(`agentes-ia:${ctx.userId}`, RATE_LIMITS.aiDraft);
    if (!limit.success) return rateLimitResponse(limit);
    const b = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    let agente;
    try {
      agente = await armarAgenteConIa(ctx.accountId, {
        interno: b.interno !== false,
        sitio: s(b.sitio) || undefined,
        flujo_id: s(b.flujo_id) || undefined,
        etiqueta: s(b.etiqueta) || undefined,
        extra: s(b.extra) || undefined,
      });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : 'No se pudo armar el agente' }, { status: 400 });
    }
    const { count } = await ctx.supabase
      .from('ai_agents')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', ctx.accountId);
    const { data, error } = await ctx.supabase
      .from('ai_agents')
      .insert({ ...filaDeAgente(agente), is_active: false, is_default: (count ?? 0) === 0, account_id: ctx.accountId })
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return NextResponse.json({ agente: normalizarAgente(data as Record<string, unknown>) }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { filaDeAgente, normalizarAgente } from '@/lib/agentes/tipos';
import { modeloPorId } from '@/lib/agentes/modelos';

/** GET /api/agentes — agentes de la cuenta. */
export async function GET() {
  try {
    const ctx = await requireRole('agent');
    const { data, error } = await ctx.supabase
      .from('ai_agents')
      .select('*')
      .eq('account_id', ctx.accountId)
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    return NextResponse.json({ agentes: (data ?? []).map((f) => normalizarAgente(f as Record<string, unknown>)) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/agentes — crea un agente (admin). El primero queda como
 * predeterminado. Fuentes: `{ modelo: 'leo'|'nina'|'teo' }` (Modelos
 * listos), `{ importado: <JSON exportado> }` (Importar) o los campos
 * sueltos del agente.
 */
export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin');
    const body = ((await request.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const modelo = body.modelo ? modeloPorId(body.modelo) : null;
    if (body.modelo && !modelo) return NextResponse.json({ error: 'modelo_desconocido' }, { status: 400 });
    const importado =
      body.importado && typeof body.importado === 'object' ? (body.importado as Record<string, unknown>) : null;
    const origen: Record<string, unknown> = modelo
      ? (modelo.agente as unknown as Record<string, unknown>)
      : importado
        ? (importado.agente && typeof importado.agente === 'object'
            ? (importado.agente as Record<string, unknown>)
            : importado)
        : body;
    // Lo importado nunca trae id ni cuenta de otro lado.
    const { id: _id, account_id: _cuenta, ...limpio } = origen;
    void _id;
    void _cuenta;
    const agente = normalizarAgente({ ...limpio, account_id: ctx.accountId, is_default: false });
    const { count } = await ctx.supabase
      .from('ai_agents')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', ctx.accountId);
    // Nace APAGADO: con instrucciones vacías no debe contestar a clientes
    // reales. Se enciende con «Activo» en el editor, ya configurado.
    const fila = {
      ...filaDeAgente(agente),
      is_active: body.is_active === true,
      is_default: (count ?? 0) === 0 || agente.is_default,
      account_id: ctx.accountId,
    };
    if (fila.is_default && (count ?? 0) > 0) {
      await ctx.supabase.from('ai_agents').update({ is_default: false }).eq('account_id', ctx.accountId);
    }
    const { data, error } = await ctx.supabase.from('ai_agents').insert(fila).select('*').single();
    if (error) throw new Error(error.message);
    return NextResponse.json({ agente: normalizarAgente(data as Record<string, unknown>) }, { status: 201 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

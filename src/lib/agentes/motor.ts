/**
 * Motor de los agentes de IA tipo Leona: qué agente atiende la
 * conversación, qué modelo usa, si puede contestar ahora y qué hacer con
 * sus habilidades y datos. Lo usa la respuesta automática (auto-reply).
 */
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { iniciarFlujoPorId } from "@/lib/flows/engine";
import { etiquetar } from "@/lib/ventas/comprobante";
import { guardarValor } from "@/lib/ventas/contact-values";
import { avisarTraspasoHumano } from "@/lib/messaging/avisos";
import { dentroDeVentana, instanteMexico } from "./marcas";
import { normalizarAgente, type Agente, type Habilidad, type Motor } from "./tipos";

type Db = ReturnType<typeof supabaseAdmin>;

/** El agente de la conversación o, si no tiene, el predeterminado activo. */
export async function agenteDeConversacion(
  db: Db,
  accountId: string,
  agenteId: string | null | undefined,
): Promise<Agente | null> {
  try {
    if (agenteId) {
      const { data } = await db.from("ai_agents").select("*").eq("id", agenteId).eq("account_id", accountId).maybeSingle();
      if (data && (data as { is_active?: boolean }).is_active !== false) return normalizarAgente(data as Record<string, unknown>);
    }
    const { data } = await db
      .from("ai_agents")
      .select("*")
      .eq("account_id", accountId)
      .eq("is_default", true)
      .eq("is_active", true)
      .maybeSingle();
    return data ? normalizarAgente(data as Record<string, unknown>) : null;
  } catch {
    // Tabla aún sin migrar: sigue el agente de siempre (ai_configs).
    return null;
  }
}

/**
 * Motor → modelo. «Tú eliges cuánta inteligencia»: el modelo concreto lo
 * fija el servidor (variables AI_MODELO_ECONOMICO / AI_MODELO_AVANZADO);
 * sin ellas se usa el de la cuenta.
 */
export function modeloDelMotor(motor: Motor, modeloCuenta: string): string {
  if (motor === "economico") return process.env.AI_MODELO_ECONOMICO || modeloCuenta;
  if (motor === "avanzado") return process.env.AI_MODELO_AVANZADO || modeloCuenta;
  return modeloCuenta;
}

/** «Responder solo en horario comercial»: horario de la cuenta (por defecto L-V 9-18, CDMX). */
export async function enHorarioComercial(db: Db, accountId: string, ahora = new Date()): Promise<boolean> {
  const { data } = await db.from("accounts").select("timezone, business_hours").eq("id", accountId).maybeSingle();
  const cuenta = (data ?? {}) as {
    timezone?: string;
    business_hours?: { enabled?: boolean; days?: number[]; start?: string; end?: string };
  };
  const bh = cuenta.business_hours;
  if (bh && bh.enabled === false) return true;
  return dentroDeVentana(
    ahora,
    { dias: bh?.days ?? [1, 2, 3, 4, 5], desde: bh?.start ?? "09:00", hasta: bh?.end ?? "18:00" },
    cuenta.timezone || "America/Mexico_City",
  );
}

/** «Apagar cuando un humano asume»: el último mensaje saliente lo escribió una persona. */
export function humanoAsumio(recientes: Array<{ sender_type?: string | null; ai_generated?: boolean | null }>): boolean {
  const ultimoSaliente = [...recientes].reverse().find((m) => m.sender_type && m.sender_type !== "customer");
  return Boolean(ultimoSaliente && ultimoSaliente.sender_type === "agent" && ultimoSaliente.ai_generated !== true);
}

export interface CtxAgente {
  accountId: string;
  userId: string;
  contactId: string;
  conversationId: string;
  connectionId: string | null;
  textoCliente: string;
}

/** Habilidades pedidas por el modelo, en el orden del agente y sin repetir. */
export function habilidadesPedidas(agente: Agente, ids: string[]): Habilidad[] {
  return agente.habilidades.filter((h) => h.activa && ids.includes(h.id) && h.accion !== "call_mcp");
}

/** ¿Alguna habilidad pide no mandar el texto, o mandarlo después? */
export function ordenDeRespuesta(habilidades: Habilidad[]): "before" | "after" | "none" {
  if (habilidades.some((h) => h.respuesta === "none")) return "none";
  if (habilidades.some((h) => h.respuesta === "after")) return "after";
  return "before";
}

/** Ejecuta las habilidades. Nunca lanza: cada una se intenta por separado. */
export async function ejecutarHabilidades(db: Db, agente: Agente, habilidades: Habilidad[], ctx: CtxAgente): Promise<string[]> {
  const hechas: string[] = [];
  for (const h of habilidades) {
    try {
      if (h.accion === "trigger_flow" && h.flujo_id) {
        const r = await iniciarFlujoPorId({ ...ctx, flowId: h.flujo_id, motivo: `agente-${agente.id}` });
        if (r.iniciado) hechas.push(h.id);
      } else if (h.accion === "transfer_human") {
        await db.from("conversations").update({ ai_autoreply_disabled: true, status: "open" }).eq("id", ctx.conversationId);
        await avisarTraspasoHumano({
          accountId: ctx.accountId,
          contactId: ctx.contactId,
          conversationId: ctx.conversationId,
          texto: ctx.textoCliente,
        });
        hechas.push(h.id);
      } else if (h.accion === "apply_label" && h.etiqueta) {
        await etiquetar(ctx.accountId, ctx.userId, ctx.contactId, h.etiqueta);
        hechas.push(h.id);
      } else if (h.accion === "close_conversation") {
        await db
          .from("conversations")
          .update({ status: "closed", closed_at: new Date().toISOString(), ai_autoreply_disabled: true })
          .eq("id", ctx.conversationId);
        hechas.push(h.id);
      } else if (h.accion === "fill_field" || h.accion === "compose_message") {
        // El dato lo trae [[DATO:…]] y el mensaje lo escribe el agente.
        hechas.push(h.id);
      }
    } catch (err) {
      console.error(`[agentes] habilidad ${h.id} falló:`, err instanceof Error ? err.message : err);
    }
  }
  return hechas;
}

/** Guarda los datos anotados ([[DATO:campo=valor]]) que el agente tiene permitidos. */
export async function guardarDatos(
  agente: Agente,
  datos: Array<{ campo: string; valor: string }>,
  ctx: Pick<CtxAgente, "accountId" | "userId" | "contactId">,
): Promise<number> {
  const permitidos = new Set([
    ...agente.campos.filter((c) => c.activo).map((c) => c.campo),
    ...agente.habilidades.filter((h) => h.accion === "fill_field" && h.campo).map((h) => h.campo as string),
  ]);
  let n = 0;
  for (const d of datos) {
    if (!permitidos.has(d.campo)) continue;
    try {
      await guardarValor(ctx.accountId, ctx.userId, ctx.contactId, d.campo, d.valor.slice(0, 300));
      n++;
    } catch (err) {
      console.error(`[agentes] no se pudo guardar ${d.campo}:`, err instanceof Error ? err.message : err);
    }
  }
  return n;
}

export interface TareaAgente {
  habilidad_id: string;
  agent_id: string;
  run_at: string;
  creada_at: string;
}

/**
 * Separa las habilidades «El día que el lead diga» con fecha futura (se
 * programan) de las que van ya. Sin fecha válida, o ya vencida, va ya.
 */
export function separarProgramadas(
  habilidades: Habilidad[],
  fechas: Record<string, { fecha: string; hora?: string }>,
  ahora = new Date(),
): { ahora: Habilidad[]; programadas: Array<{ habilidad: Habilidad; runAt: Date }> } {
  const ya: Habilidad[] = [];
  const programadas: Array<{ habilidad: Habilidad; runAt: Date }> = [];
  for (const h of habilidades) {
    const f = h.cuando === "on_date" ? fechas[h.id] : undefined;
    const runAt = f ? instanteMexico(f.fecha, f.hora) : null;
    if (runAt && runAt.getTime() > ahora.getTime() + 60_000) programadas.push({ habilidad: h, runAt });
    else ya.push(h);
  }
  return { ahora: ya, programadas };
}

/** Guarda las habilidades programadas en la conversación (reemplaza las de la misma habilidad). */
export async function programarHabilidades(
  db: Db,
  conversationId: string,
  agente: Agente,
  programadas: Array<{ habilidad: Habilidad; runAt: Date }>,
): Promise<void> {
  if (!programadas.length) return;
  const { data } = await db.from("conversations").select("agente_tareas").eq("id", conversationId).maybeSingle();
  const actuales = (((data as { agente_tareas?: unknown } | null)?.agente_tareas ?? []) as TareaAgente[]).filter(
    (t) => !programadas.some((p) => p.habilidad.id === t.habilidad_id && t.agent_id === agente.id),
  );
  const nuevas: TareaAgente[] = programadas.map((p) => ({
    habilidad_id: p.habilidad.id,
    agent_id: agente.id,
    run_at: p.runAt.toISOString(),
    creada_at: new Date().toISOString(),
  }));
  await db.from("conversations").update({ agente_tareas: [...actuales, ...nuevas] }).eq("id", conversationId);
}

/** Cron: ejecuta las habilidades programadas que ya vencieron. Nunca lanza. */
export async function procesarTareasAgentes(ahora = new Date()): Promise<number> {
  const db = supabaseAdmin();
  let hechas = 0;
  try {
    const { data } = await db
      .from("conversations")
      .select("id, account_id, user_id, contact_id, connection_id, agente_tareas")
      .neq("agente_tareas", "[]")
      .is("archived_at", null)
      .limit(200);
    for (const c of (data ?? []) as Array<{
      id: string;
      account_id: string;
      user_id: string;
      contact_id: string;
      connection_id: string | null;
      agente_tareas: TareaAgente[];
    }>) {
      const tareas = Array.isArray(c.agente_tareas) ? c.agente_tareas : [];
      const vencidas = tareas.filter((t) => Date.parse(t.run_at) <= ahora.getTime());
      if (!vencidas.length) continue;
      // Se quitan ANTES de ejecutar: si falla, no se repite en bucle.
      await db
        .from("conversations")
        .update({ agente_tareas: tareas.filter((t) => !vencidas.includes(t)) })
        .eq("id", c.id);
      for (const t of vencidas) {
        const { data: fila } = await db.from("ai_agents").select("*").eq("id", t.agent_id).eq("account_id", c.account_id).maybeSingle();
        if (!fila) continue;
        const agente = normalizarAgente(fila as Record<string, unknown>);
        const h = agente.habilidades.find((x) => x.id === t.habilidad_id && x.activa);
        if (!h) continue;
        const ok = await ejecutarHabilidades(db, agente, [h], {
          accountId: c.account_id,
          userId: c.user_id,
          contactId: c.contact_id,
          conversationId: c.id,
          connectionId: c.connection_id,
          textoCliente: "",
        });
        hechas += ok.length;
      }
    }
  } catch (err) {
    console.error("[agentes] tareas programadas:", err instanceof Error ? err.message : err);
  }
  return hechas;
}

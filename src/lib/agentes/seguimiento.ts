/**
 * Follow-up de los agentes (pestaña Habilidades → Follow-up de Leona):
 * si el lead se queda en silencio después de la respuesta del agente, el
 * agente vuelve a escribir (o se dispara un flujo). Hasta 5 por agente,
 * cada uno con su espera, días y horario. Lo llama el cron cada minuto.
 *
 * Solo dentro de la ventana de 24 h de WhatsApp (texto libre); fuera de
 * ella haría falta una plantilla. Si el lead escribe, la cuenta vuelve a 0.
 */
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { iniciarFlujoPorId } from "@/lib/flows/engine";
import { engineSendText } from "@/lib/flows/meta-send";
import { loadAiConfig } from "@/lib/ai/config";
import { generateReply } from "@/lib/ai/generate";
import { buildConversationContext } from "@/lib/ai/context";
import { dentroDeVentana, minutosDeEspera, separarMarcasAgente } from "./marcas";
import { modeloDelMotor } from "./motor";
import { promptDelAgente } from "./prompt";
import { normalizarAgente, type Agente, type Seguimiento } from "./tipos";

const VENTANA_24H_MS = 24 * 60 * 60 * 1000;

export interface ConvSeguimiento {
  id: string;
  last_inbound_at: string | null;
  last_reply_at: string | null;
  agente_seguimiento: number | null;
  agente_seguimiento_at: string | null;
}

/**
 * Qué follow-up toca ahora (o null). Puro para poder probarlo:
 * - el lead escribió después del último follow-up → la cuenta vuelve a 0;
 * - el último mensaje es del lead → no toca (le toca responder al agente);
 * - fuera de la ventana de 24 h → no se puede mandar texto libre.
 */
export function seguimientoQueToca(
  conv: ConvSeguimiento,
  seguimientos: Seguimiento[],
  ahora: Date,
): { indice: number; seguimiento: Seguimiento } | null {
  if (!conv.last_reply_at || !conv.last_inbound_at) return null;
  const entrada = Date.parse(conv.last_inbound_at);
  const respuesta = Date.parse(conv.last_reply_at);
  if (entrada >= respuesta) return null;
  if (ahora.getTime() - entrada >= VENTANA_24H_MS) return null;
  const ultimoSeg = conv.agente_seguimiento_at ? Date.parse(conv.agente_seguimiento_at) : 0;
  const indice = ultimoSeg && entrada > ultimoSeg ? 0 : (conv.agente_seguimiento ?? 0);
  const seguimiento = seguimientos[indice];
  if (!seguimiento) return null;
  const desde = indice === 0 ? respuesta : Math.max(ultimoSeg, respuesta);
  if (ahora.getTime() - desde < minutosDeEspera(seguimiento) * 60_000) return null;
  if (!dentroDeVentana(ahora, seguimiento)) return null;
  return { indice, seguimiento };
}

/** Recorre las conversaciones con agente y manda los follow-ups que tocan. Nunca lanza. */
export async function procesarSeguimientos(ahora = new Date()): Promise<number> {
  const db = supabaseAdmin();
  let enviados = 0;
  try {
    const { data: agentesCrudos } = await db.from("ai_agents").select("*").eq("is_active", true);
    const agentes = ((agentesCrudos ?? []) as Array<Record<string, unknown>>)
      .map(normalizarAgente)
      .filter((a) => a.seguimientos.length > 0);
    if (!agentes.length) return 0;
    const porId = new Map(agentes.map((a) => [a.id, a]));
    const predeterminado = new Map(agentes.filter((a) => a.is_default).map((a) => [a.account_id, a]));
    const cuentas = [...new Set(agentes.map((a) => a.account_id))];

    const desde = new Date(ahora.getTime() - VENTANA_24H_MS).toISOString();
    const { data: convs } = await db
      .from("conversations")
      .select(
        "id, account_id, user_id, contact_id, connection_id, ai_agent_id, last_inbound_at, last_reply_at, agente_seguimiento, agente_seguimiento_at, ai_autoreply_disabled, assigned_agent_id, status, archived_at",
      )
      .in("account_id", cuentas)
      .gte("last_inbound_at", desde)
      .eq("ai_autoreply_disabled", false)
      .is("assigned_agent_id", null)
      .is("archived_at", null)
      .neq("status", "closed")
      .limit(500);

    for (const c of (convs ?? []) as Array<Record<string, unknown> & ConvSeguimiento>) {
      const agente =
        (c.ai_agent_id ? porId.get(String(c.ai_agent_id)) : undefined) ??
        predeterminado.get(String(c.account_id));
      if (!agente) continue;
      const toca = seguimientoQueToca(c, agente.seguimientos, ahora);
      if (!toca) continue;
      // Se marca ANTES de mandar: si el envío falla no se reintenta en bucle.
      const { data: marcada } = await db
        .from("conversations")
        .update({ agente_seguimiento: toca.indice + 1, agente_seguimiento_at: ahora.toISOString() })
        .eq("id", c.id)
        .eq("agente_seguimiento", c.agente_seguimiento ?? 0)
        .select("id");
      if (!marcada?.length) continue;
      const ok = await mandarSeguimiento(agente, toca.seguimiento, toca.indice, {
        accountId: String(c.account_id),
        userId: String(c.user_id),
        contactId: String(c.contact_id),
        conversationId: c.id,
        connectionId: (c.connection_id as string | null) ?? null,
      });
      if (ok) enviados++;
    }
  } catch (err) {
    console.error("[agentes] follow-up:", err instanceof Error ? err.message : err);
  }
  return enviados;
}

async function mandarSeguimiento(
  agente: Agente,
  s: Seguimiento,
  indice: number,
  ctx: { accountId: string; userId: string; contactId: string; conversationId: string; connectionId: string | null },
): Promise<boolean> {
  try {
    if (s.modo === "flujo") {
      if (!s.flujo_id) return false;
      return (await iniciarFlujoPorId({ ...ctx, flowId: s.flujo_id, motivo: `seguimiento-${indice + 1}` })).iniciado;
    }
    const db = supabaseAdmin();
    const config = await loadAiConfig(db, ctx.accountId);
    if (!config) return false;
    const messages = await buildConversationContext(db, ctx.conversationId);
    if (!messages.length) return false;
    const systemPrompt = `${promptDelAgente(agente)}

SEGUIMIENTO ${indice + 1}: el cliente no ha respondido a tu último mensaje. Escribe UN mensaje corto (1 o 2 renglones) para retomar la conversación, sin presionar, sin repetir lo que ya dijiste y terminando con una sola pregunta. No uses marcas [[…]].`;
    const { text } = await generateReply({
      config: { ...config, model: modeloDelMotor(agente.configuracion.motor, config.model) },
      systemPrompt,
      messages,
    });
    const limpio = separarMarcasAgente(text ?? "").texto.replace(/\[\[[^\]]*\]\]/g, "").trim();
    if (!limpio) return false;
    await engineSendText({ ...ctx, text: limpio, aiGenerated: true } as Parameters<typeof engineSendText>[0]);
    return true;
  } catch (err) {
    console.error("[agentes] no se pudo mandar el follow-up:", err instanceof Error ? err.message : err);
    return false;
  }
}

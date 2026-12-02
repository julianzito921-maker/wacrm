// ============================================================
// RETIRO DE UN NÚMERO BANEADO — 18-nov-2026
//
// Cuando Meta banea un número, nada de lo que el CRM tenga ligado a él
// debe seguir vivo: ni esperas, ni cola, ni flujos, ni automatizaciones,
// ni las plantillas de esa WABA. Y la conexión (whatsapp_config) se
// borra para que la cuenta pueda conectar un número NUEVO y legítimo.
//
// Lo que NO se borra aquí: contactos, conversaciones y mensajes. Son el
// historial de ventas; borrarlos es otra decisión (script aparte, con
// respaldo).
//
// Antes de borrar se deja una ficha del número en `messaging_alerts`
// (regla «numero_retirado») para poder apelar en Meta o reconectarlo.
//
// Los flujos y automatizaciones quedan APAGADOS, no borrados: el embudo
// que estaba corriendo cuando llegó el baneo es sospechoso y se revisa
// antes de volver a encenderlo con el número nuevo.
// ============================================================

import { supabaseAdmin } from "@/lib/flows/admin-client";
import { apagarPuenteBotcake, esBotcake } from "@/lib/whatsapp/botcake";
import { decrypt } from "@/lib/whatsapp/encryption";

export interface EstadoNumero {
  status?: string | null;
  name_status?: string | null;
  verified_name?: string | null;
  display_phone_number?: string | null;
}

export interface AlertaNumero {
  regla: "numero_baneado" | "numero_restringido" | "nombre_rechazado";
  severidad: "warning" | "critical";
  texto: string;
}

const NOMBRE_RECHAZADO = new Set(["DECLINED", "REJECTED", "NON_EXISTS"]);

/** Lee el estado que da Meta y dice qué alertas tocan y si hay que retirar el número. */
export function diagnosticoNumero(info: EstadoNumero): {
  retirar: boolean;
  alertas: AlertaNumero[];
} {
  const estado = (info.status ?? "").toUpperCase();
  const nombre = (info.name_status ?? "").toUpperCase();
  const alertas: AlertaNumero[] = [];

  if (estado === "BANNED") {
    alertas.push({
      regla: "numero_baneado",
      severidad: "critical",
      texto: `Meta baneó el número ${info.display_phone_number ?? ""}. Se retira del CRM; apelar en Business Support Home.`,
    });
  } else if (estado === "RESTRICTED" || estado === "FLAGGED") {
    alertas.push({
      regla: "numero_restringido",
      severidad: "critical",
      texto: `El número ${info.display_phone_number ?? ""} está ${estado} en Meta. Bajar el ritmo y revisar el embudo.`,
    });
  }

  if (NOMBRE_RECHAZADO.has(nombre)) {
    alertas.push({
      regla: "nombre_rechazado",
      severidad: "critical",
      texto: `Meta rechazó el nombre visible «${info.verified_name ?? ""}» (${nombre}). Cambiarlo en WhatsApp Manager por uno que coincida con la marca y su sitio web.`,
    });
  }

  return { retirar: estado === "BANNED", alertas };
}

export interface ResumenRetiro {
  cuenta: string;
  phoneNumberId: string | null;
  esperasCanceladas: number;
  colaCancelada: number;
  corridasCanceladas: number;
  flujosApagados: number;
  automatizacionesApagadas: number;
  plantillasBorradas: number;
  conexionBorrada: boolean;
  errores: string[];
}

/**
 * Retira el número conectado a la cuenta. Nunca lanza: cada paso se
 * intenta por separado y los fallos quedan en `errores`.
 */
export async function retirarNumero(
  accountId: string,
  motivo: string,
  info: EstadoNumero = {},
): Promise<ResumenRetiro> {
  const db = supabaseAdmin();
  const r: ResumenRetiro = {
    cuenta: accountId,
    phoneNumberId: null,
    esperasCanceladas: 0,
    colaCancelada: 0,
    corridasCanceladas: 0,
    flujosApagados: 0,
    automatizacionesApagadas: 0,
    plantillasBorradas: 0,
    conexionBorrada: false,
    errores: [],
  };
  const paso = async (nombre: string, fn: () => Promise<number | void>) => {
    try {
      return await fn();
    } catch (err) {
      r.errores.push(`${nombre}: ${err instanceof Error ? err.message : String(err)}`);
      return 0;
    }
  };
  const contar = (data: unknown) => (Array.isArray(data) ? data.length : 0);

  // 0) Ficha del número antes de borrar nada.
  const { data: conf } = await db
    .from("whatsapp_config")
    .select("id, phone_number_id, waba_id, connected_at")
    .eq("account_id", accountId)
    .maybeSingle();
  const config = conf as {
    id: string;
    phone_number_id: string;
    waba_id: string | null;
    connected_at: string | null;
  } | null;
  r.phoneNumberId = config?.phone_number_id ?? null;

  await paso("ficha", async () => {
    await db.from("messaging_alerts").insert({
      account_id: accountId,
      regla: "numero_retirado",
      severidad: "critical",
      detalle: {
        motivo,
        phone_number_id: config?.phone_number_id ?? null,
        waba_id: config?.waba_id ?? null,
        conectado_desde: config?.connected_at ?? null,
        numero: info.display_phone_number ?? null,
        nombre: info.verified_name ?? null,
        estado_meta: info.status ?? null,
        estado_nombre: info.name_status ?? null,
      } as never,
      accion: "numero_retirado",
    });
  });

  // 1) Esperas de automatizaciones.
  r.esperasCanceladas = (await paso("esperas", async () => {
    const { data, error } = await db
      .from("automation_pending_executions")
      .update({ status: "expired" })
      .eq("account_id", accountId)
      .in("status", ["pending", "awaiting_reply"])
      .select("id");
    if (error) throw new Error(error.message);
    return contar(data);
  })) as number;

  // 2) Cola de salida.
  r.colaCancelada = (await paso("cola", async () => {
    const { data, error } = await db
      .from("outbound_message_queue")
      .update({ status: "CANCELLED", cancel_reason: `numero_retirado: ${motivo}` })
      .eq("account_id", accountId)
      .in("status", ["PENDING"])
      .select("id");
    if (error) throw new Error(error.message);
    return contar(data);
  })) as number;

  // 3) Flujos: cortar corridas y apagar (a borrador, no se borran).
  const { data: flujos } = await db
    .from("flows")
    .select("id, status")
    .eq("account_id", accountId);
  const idsFlujos = ((flujos as Array<{ id: string; status: string }> | null) ?? []).map((f) => f.id);
  if (idsFlujos.length) {
    r.corridasCanceladas = (await paso("corridas", async () => {
      const { data, error } = await db
        .from("flow_runs")
        .update({ status: "cancelled" })
        .in("flow_id", idsFlujos)
        .eq("status", "active")
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    })) as number;
    r.flujosApagados = (await paso("flujos", async () => {
      const { data, error } = await db
        .from("flows")
        .update({ status: "draft" })
        .eq("account_id", accountId)
        .eq("status", "active")
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    })) as number;
  }

  // 4) Automatizaciones apagadas.
  r.automatizacionesApagadas = (await paso("automatizaciones", async () => {
    const { data, error } = await db
      .from("automations")
      .update({ is_active: false })
      .eq("account_id", accountId)
      .eq("is_active", true)
      .select("id");
    if (error) throw new Error(error.message);
    return contar(data);
  })) as number;

  // 5) Plantillas: eran de la WABA baneada; no sirven en otra.
  r.plantillasBorradas = (await paso("plantillas", async () => {
    const { data, error } = await db
      .from("message_templates")
      .delete()
      .eq("account_id", accountId)
      .select("id");
    if (error) throw new Error(error.message);
    return contar(data);
  })) as number;

  // 6) La conexión: al borrarla, la cuenta queda libre para otro número.
  if (config) {
    await paso("conexion", async () => {
      const { error } = await db.from("whatsapp_config").delete().eq("id", config.id);
      if (error) throw new Error(error.message);
      r.conexionBorrada = true;
    });
  }

  console.warn("[retiro] número retirado:", JSON.stringify(r));
  return r;
}

// ============================================================
// RETIRO POR CONEXIÓN — 01-dic-2026 (islas, D-API, Botcake)
//
// `retirarNumero` es de cuando había un número por cuenta: apaga TODO.
// Con varias conexiones por cuenta se retira solo la conexión baneada:
//   1. ficha en messaging_alerts;
//   2. corta corridas, esperas y cola de SUS conversaciones;
//   3. ARCHIVA (no borra) sus conversaciones y los contactos que solo
//      hablaron con ella (migración 101; el dashboard deja de verlos);
//   4. apaga los flujos de esa conexión; los de toda la cuenta y las
//      automatizaciones solo si ya no queda otro número vivo;
//   5. borra sus plantillas (eran de esa WABA);
//   6. Botcake: apaga la respuesta predeterminada (el puente);
//   7. la conexión queda inactiva y marcada como bloqueada (no se borra:
//      sus conversaciones archivadas la siguen apuntando).
// Meta se limpia a mano (regla de Julián). Nunca lanza.
// ============================================================

export interface ResumenRetiroConexion {
  conexion: string;
  cuenta: string | null;
  numero: string | null;
  conversacionesArchivadas: number;
  contactosArchivados: number;
  corridasCanceladas: number;
  esperasCanceladas: number;
  colaCancelada: number;
  flujosApagados: number;
  automatizacionesApagadas: number;
  plantillasBorradas: number;
  botcakeApagado: boolean;
  conexionDesactivada: boolean;
  errores: string[];
}

/** Ids de a 500 para no pasar el límite de URL de PostgREST. */
export function trozos<T>(lista: T[], n = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

export async function retirarConexion(
  connectionId: string,
  motivo: string,
  info: EstadoNumero = {},
): Promise<ResumenRetiroConexion> {
  const db = supabaseAdmin();
  const ahora = new Date().toISOString();
  const r: ResumenRetiroConexion = {
    conexion: connectionId,
    cuenta: null,
    numero: null,
    conversacionesArchivadas: 0,
    contactosArchivados: 0,
    corridasCanceladas: 0,
    esperasCanceladas: 0,
    colaCancelada: 0,
    flujosApagados: 0,
    automatizacionesApagadas: 0,
    plantillasBorradas: 0,
    botcakeApagado: false,
    conexionDesactivada: false,
    errores: [],
  };
  const paso = async <T>(nombre: string, fn: () => Promise<T>, porDefecto: T): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      r.errores.push(`${nombre}: ${err instanceof Error ? err.message : String(err)}`);
      return porDefecto;
    }
  };
  const contar = (data: unknown) => (Array.isArray(data) ? data.length : 0);

  const { data: fila } = await db
    .from("whatsapp_connections")
    .select("id, account_id, name, phone_number, display_phone_number, phone_number_id, waba_id, access_token, created_at")
    .eq("id", connectionId)
    .maybeSingle();
  const con = fila as {
    id: string;
    account_id: string;
    name: string | null;
    phone_number: string | null;
    display_phone_number: string | null;
    phone_number_id: string;
    waba_id: string | null;
    access_token: string | null;
    created_at: string | null;
  } | null;
  if (!con) {
    r.errores.push("conexión no encontrada");
    return r;
  }
  r.cuenta = con.account_id;
  r.numero = con.display_phone_number ?? con.phone_number;

  // 1) Ficha antes de tocar nada.
  await paso("ficha", async () => {
    await db.from("messaging_alerts").insert({
      account_id: con.account_id,
      regla: "numero_retirado",
      severidad: "critical",
      detalle: {
        motivo,
        conexion_id: con.id,
        nombre: con.name,
        numero: r.numero,
        phone_number_id: con.phone_number_id,
        waba_id: con.waba_id,
        conectado_desde: con.created_at,
        estado_meta: info.status ?? null,
        estado_nombre: info.name_status ?? null,
      } as never,
      accion: "numero_retirado",
    });
  }, undefined);

  // Conversaciones de esta conexión y sus contactos.
  const convs = await paso("conversaciones", async () => {
    const { data, error } = await db
      .from("conversations")
      .select("id, contact_id")
      .eq("connection_id", con.id);
    if (error) throw new Error(error.message);
    return (data ?? []) as Array<{ id: string; contact_id: string | null }>;
  }, [] as Array<{ id: string; contact_id: string | null }>);
  const idsConv = convs.map((c) => c.id);
  const idsContactos = [...new Set(convs.map((c) => c.contact_id).filter((x): x is string => !!x))];

  // Contactos que también hablan con otra conexión: esos NO se archivan.
  const compartidos = new Set<string>();
  for (const grupo of trozos(idsContactos)) {
    await paso("contactos_compartidos", async () => {
      const { data, error } = await db
        .from("conversations")
        .select("contact_id")
        .in("contact_id", grupo)
        .neq("connection_id", con.id)
        .is("archived_at", null);
      if (error) throw new Error(error.message);
      for (const x of (data ?? []) as Array<{ contact_id: string }>) compartidos.add(x.contact_id);
    }, undefined);
  }
  const soloDeEsta = idsContactos.filter((id) => !compartidos.has(id));

  // 2) Corridas, esperas y cola.
  for (const grupo of trozos(idsConv)) {
    r.corridasCanceladas += await paso("corridas", async () => {
      const { data, error } = await db
        .from("flow_runs")
        .update({ status: "cancelled", ended_at: ahora, end_reason: "numero_retirado" })
        .in("conversation_id", grupo)
        .eq("status", "active")
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    }, 0);
    r.colaCancelada += await paso("cola", async () => {
      const { data, error } = await db
        .from("outbound_message_queue")
        .update({ status: "CANCELLED", cancel_reason: `numero_retirado: ${motivo}` })
        .in("conversation_id", grupo)
        .eq("status", "PENDING")
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    }, 0);
  }
  for (const grupo of trozos(soloDeEsta)) {
    r.esperasCanceladas += await paso("esperas", async () => {
      const { data, error } = await db
        .from("automation_pending_executions")
        .update({ status: "expired" })
        .in("contact_id", grupo)
        .in("status", ["pending", "awaiting_reply"])
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    }, 0);
  }

  // 3) Archivar (no borrar).
  for (const grupo of trozos(idsConv)) {
    r.conversacionesArchivadas += await paso("archivar_conversaciones", async () => {
      const { data, error } = await db
        .from("conversations")
        .update({ archived_at: ahora, status: "closed", ai_autoreply_disabled: true })
        .in("id", grupo)
        .is("archived_at", null)
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    }, 0);
  }
  for (const grupo of trozos(soloDeEsta)) {
    r.contactosArchivados += await paso("archivar_contactos", async () => {
      const { data, error } = await db
        .from("contacts")
        .update({ archived_at: ahora })
        .in("id", grupo)
        .is("archived_at", null)
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    }, 0);
  }

  // 4) Flujos y automatizaciones.
  const quedanOtras = await paso("otras_conexiones", async () => {
    const { count, error } = await db
      .from("whatsapp_connections")
      .select("id", { count: "exact", head: true })
      .eq("account_id", con.account_id)
      .neq("id", con.id)
      .eq("status", "connected")
      .neq("active", false);
    if (error) throw new Error(error.message);
    return (count ?? 0) > 0;
  }, true);
  r.flujosApagados = await paso("flujos", async () => {
    let q = db
      .from("flows")
      .update({ status: "draft", auto_paused_at: ahora, auto_pause_reason: `numero_retirado: ${motivo}` })
      .eq("account_id", con.account_id)
      .eq("status", "active");
    // Con otros números vivos solo se apagan los flujos de ESTA conexión.
    q = quedanOtras ? q.eq("connection_id", con.id) : q.or(`connection_id.is.null,connection_id.eq.${con.id}`);
    const { data, error } = await q.select("id");
    if (error) throw new Error(error.message);
    return contar(data);
  }, 0);
  if (!quedanOtras) {
    r.automatizacionesApagadas = await paso("automatizaciones", async () => {
      const { data, error } = await db
        .from("automations")
        .update({ is_active: false })
        .eq("account_id", con.account_id)
        .eq("is_active", true)
        .select("id");
      if (error) throw new Error(error.message);
      return contar(data);
    }, 0);
  }

  // 5) Plantillas de esta conexión.
  r.plantillasBorradas = await paso("plantillas", async () => {
    const { data, error } = await db
      .from("message_templates")
      .delete()
      .eq("account_id", con.account_id)
      .eq("connection_id", con.id)
      .select("id");
    if (error) throw new Error(error.message);
    return contar(data);
  }, 0);

  // 6) Botcake: apagar el puente (respuesta predeterminada).
  if (esBotcake(con.phone_number_id) && con.access_token) {
    r.botcakeApagado = await paso("botcake", async () => {
      await apagarPuenteBotcake({ apiKey: decrypt(con.access_token!), phoneNumberId: con.phone_number_id });
      return true;
    }, false);
  }

  // 7) Conexión inactiva y bloqueada.
  r.conexionDesactivada = await paso("conexion", async () => {
    const { error } = await db
      .from("whatsapp_connections")
      .update({
        active: false,
        is_default: false,
        status: "disconnected",
        health_status: "blocked",
        restriction_scope: "all",
        health_reason: `Retirado: ${motivo}`,
        last_health_event_at: ahora,
      })
      .eq("id", con.id);
    if (error) throw new Error(error.message);
    return true;
  }, false);

  console.warn("[retiro] conexión retirada:", JSON.stringify(r));
  return r;
}

/**
 * Agentes de IA tipo Leona: forma de cada pestaña del editor y valores
 * por defecto. `normalizarAgente` acepta cualquier JSON (lo que venga de
 * la base o del formulario) y devuelve un agente completo y seguro.
 */

export type Objetivo = "sell" | "schedule" | "answer" | "qualify";
export type Estilo = "vendedor" | "soporte" | "consultivo" | "desenfadado";
export type AccionHabilidad =
  | "trigger_flow"
  | "transfer_human"
  | "apply_label"
  | "fill_field"
  | "close_conversation"
  | "compose_message"
  | "call_mcp";
export type CuandoHabilidad = "now" | "on_date";
export type RespuestaHabilidad = "before" | "after" | "none";
export type Motor = "economico" | "equilibrado" | "avanzado";

export interface Instrucciones {
  /** «Función (solo tú la ves)», máx. 120. */
  funcion: string;
  que_hace: string;
  objetivo: Objetivo;
  cliente: string;
  estilo: Estilo;
  /** «Escribe 3 mensajes como los dirías tú». */
  ejemplos: [string, string, string];
  reglas: string;
  nunca_hablar: string;
  /** Con moderación: máximo uno por mensaje. */
  emojis: boolean;
  /** Opcional: si está vacío se arma con lo de arriba. */
  prompt: string;
}

export interface Habilidad {
  id: string;
  /** La situación del cliente (máx. 240). */
  situacion: string;
  accion: AccionHabilidad;
  cuando: CuandoHabilidad;
  flujo_id?: string;
  etiqueta?: string;
  campo?: string;
  /** Instrucción extra para «Mensaje del agente». */
  mensaje?: string;
  respuesta: RespuestaHabilidad;
  activa: boolean;
}

export interface Seguimiento {
  id: string;
  esperar: number;
  unidad: "minutes" | "hours";
  /** 0 = domingo … 6 = sábado. Vacío = toda la semana. */
  dias: number[];
  desde: string;
  hasta: string;
  /** El agente escribe o se dispara un flujo. */
  modo: "agente" | "flujo";
  flujo_id?: string;
}

export interface CampoDato {
  id: string;
  descripcion: string;
  campo: string;
  activo: boolean;
}

export interface ArchivoAgente {
  clave: string;
  nombre: string;
  url: string;
  tipo: "document" | "image" | "audio" | "video";
}

export interface ConfigAgente {
  buffer_segundos: 0 | 3 | 5 | 8 | 12;
  partir: boolean;
  oir_audio: boolean;
  ver_imagen: boolean;
  solo_horario: boolean;
  parar_con_humano: boolean;
  parar_sin_avance: boolean;
  max_sin_avance: number;
  firmar: boolean;
  motor: Motor;
  sin_tokens: { modo: "nada" | "flujo" | "notificar"; flujo_id?: string; telefono?: string };
}

export interface Agente {
  id: string;
  account_id: string;
  name: string;
  avatar_url: string | null;
  is_default: boolean;
  is_active: boolean;
  instrucciones: Instrucciones;
  habilidades: Habilidad[];
  seguimientos: Seguimiento[];
  conocimiento: string;
  campos: CampoDato[];
  archivos: ArchivoAgente[];
  configuracion: ConfigAgente;
}

export const MAX_SEGUIMIENTOS = 5;
export const MAX_SITUACION = 240;
export const MAX_FUNCION = 120;
export const MAX_DESCRIPCION_CAMPO = 160;
export const MAX_NOMBRE_CAMPO = 80;

export const OBJETIVOS: Record<Objetivo, string> = {
  sell: "Vender",
  schedule: "Agendar",
  answer: "Resolver duda",
  qualify: "Calificar",
};

export const ESTILOS: Record<Estilo, { titulo: string; detalle: string }> = {
  vendedor: { titulo: "Vendedor", detalle: "Pregunta corto, urgencia leve, siempre el siguiente paso" },
  soporte: { titulo: "Soporte", detalle: "Resuelve rápido, toma el problema, sin vueltas" },
  consultivo: { titulo: "Consultivo", detalle: "Pregunta antes de ofrecer, explica con calma" },
  desenfadado: { titulo: "Desenfadado", detalle: "Informal, jerga ligera, frases cortas" },
};

export const ACCIONES: Record<AccionHabilidad, string> = {
  trigger_flow: "Disparar flujo",
  transfer_human: "Transferir a humano",
  apply_label: "Etiquetar",
  fill_field: "Completar campo",
  close_conversation: "Cerrar atención",
  compose_message: "Mensaje del agente",
  call_mcp: "MCP externo",
};

export const MOTORES: Record<Motor, { titulo: string; detalle: string }> = {
  economico: { titulo: "Económico", detalle: "Respuestas directas, preguntas simples" },
  equilibrado: { titulo: "Equilibrado", detalle: "Entiende el contexto y dispara el flujo a tiempo" },
  avanzado: { titulo: "Avanzado", detalle: "Negociación, objeción difícil, ticket alto" },
};

/** Lo que trae Leona en «Recolección de datos» de un agente nuevo. */
export const CAMPOS_INICIALES: CampoDato[] = [
  { id: "nombre", descripcion: "Nombre del cliente", campo: "nombre", activo: true },
  { id: "ciudad", descripcion: "Ciudad o estado donde vive", campo: "ciudad", activo: true },
  { id: "producto", descripcion: "Producto que le interesa", campo: "producto", activo: true },
  { id: "email", descripcion: "Correo electrónico", campo: "email", activo: false },
  { id: "recompra", descripcion: "Si ya compró antes", campo: "recompra", activo: false },
];

export const CONFIG_INICIAL: ConfigAgente = {
  buffer_segundos: 5,
  partir: true,
  oir_audio: true,
  ver_imagen: true,
  solo_horario: false,
  parar_con_humano: true,
  parar_sin_avance: true,
  max_sin_avance: 6,
  firmar: false,
  motor: "equilibrado",
  sin_tokens: { modo: "nada" },
};

const texto = (v: unknown, max = 4000) => (typeof v === "string" ? v.slice(0, max) : "");
const uno = <T extends string>(v: unknown, opciones: readonly T[], porDefecto: T): T =>
  opciones.includes(v as T) ? (v as T) : porDefecto;
const lista = (v: unknown): Array<Record<string, unknown>> =>
  Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Array<Record<string, unknown>>) : [];
const idDe = (v: unknown, i: number) => (typeof v === "string" && v ? v.slice(0, 64) : `n${i + 1}`);
/** Clave segura para campos y archivos: minúsculas, números y guion bajo. */
export const clave = (v: unknown) =>
  texto(v, 80)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");

export function normalizarAgente(fila: Record<string, unknown>): Agente {
  const ins = (fila.instrucciones ?? {}) as Record<string, unknown>;
  const ejemplos = Array.isArray(ins.ejemplos) ? ins.ejemplos : [];
  const cfg = (fila.configuracion ?? {}) as Record<string, unknown>;
  const sinTokens = (cfg.sin_tokens ?? {}) as Record<string, unknown>;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    id: texto(fila.id, 64),
    account_id: texto(fila.account_id, 64),
    name: texto(fila.name, 60) || "Agente",
    avatar_url: typeof fila.avatar_url === "string" && fila.avatar_url ? fila.avatar_url : null,
    is_default: fila.is_default === true,
    is_active: fila.is_active !== false,
    instrucciones: {
      funcion: texto(ins.funcion, MAX_FUNCION),
      que_hace: texto(ins.que_hace, 1000),
      objetivo: uno(ins.objetivo, ["sell", "schedule", "answer", "qualify"] as const, "sell"),
      cliente: texto(ins.cliente, 300),
      estilo: uno(ins.estilo, ["vendedor", "soporte", "consultivo", "desenfadado"] as const, "vendedor"),
      ejemplos: [texto(ejemplos[0], 600), texto(ejemplos[1], 600), texto(ejemplos[2], 600)],
      reglas: texto(ins.reglas, 3000),
      nunca_hablar: texto(ins.nunca_hablar, 500),
      emojis: bool(ins.emojis, true),
      prompt: texto(ins.prompt, 20000),
    },
    habilidades: lista(fila.habilidades).map((h, i) => ({
      id: idDe(h.id, i),
      situacion: texto(h.situacion, MAX_SITUACION),
      accion: uno(
        h.accion,
        ["trigger_flow", "transfer_human", "apply_label", "fill_field", "close_conversation", "compose_message", "call_mcp"] as const,
        "trigger_flow",
      ),
      cuando: uno(h.cuando, ["now", "on_date"] as const, "now"),
      ...(texto(h.flujo_id, 64) ? { flujo_id: texto(h.flujo_id, 64) } : {}),
      ...(texto(h.etiqueta, 60) ? { etiqueta: texto(h.etiqueta, 60) } : {}),
      ...(clave(h.campo) ? { campo: clave(h.campo) } : {}),
      ...(texto(h.mensaje, 1000) ? { mensaje: texto(h.mensaje, 1000) } : {}),
      respuesta: uno(h.respuesta, ["before", "after", "none"] as const, "before"),
      activa: h.activa !== false,
    })),
    seguimientos: lista(fila.seguimientos)
      .slice(0, MAX_SEGUIMIENTOS)
      .map((s, i) => ({
        id: idDe(s.id, i),
        esperar: Math.max(1, Math.min(10_000, Number(s.esperar) || 2)),
        unidad: uno(s.unidad, ["minutes", "hours"] as const, "hours"),
        dias: (Array.isArray(s.dias) ? s.dias : [])
          .map(Number)
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
        desde: /^\d{2}:\d{2}$/.test(String(s.desde)) ? String(s.desde) : "09:00",
        hasta: /^\d{2}:\d{2}$/.test(String(s.hasta)) ? String(s.hasta) : "18:00",
        modo: uno(s.modo, ["agente", "flujo"] as const, "agente"),
        ...(texto(s.flujo_id, 64) ? { flujo_id: texto(s.flujo_id, 64) } : {}),
      })),
    conocimiento: texto(fila.conocimiento, 50_000),
    campos: (fila.campos === undefined ? CAMPOS_INICIALES : lista(fila.campos)).map((c, i) => ({
      id: idDe((c as Record<string, unknown>).id, i),
      descripcion: texto((c as Record<string, unknown>).descripcion, MAX_DESCRIPCION_CAMPO),
      campo: clave((c as Record<string, unknown>).campo).slice(0, MAX_NOMBRE_CAMPO),
      activo: (c as Record<string, unknown>).activo !== false,
    })),
    archivos: lista(fila.archivos)
      .map((a) => ({
        clave: clave(a.clave || a.nombre),
        nombre: texto(a.nombre, 120),
        url: texto(a.url, 2000),
        tipo: uno(a.tipo, ["document", "image", "audio", "video"] as const, "document"),
      }))
      .filter((a) => a.clave && /^https:\/\//.test(a.url)),
    configuracion: {
      buffer_segundos: ([0, 3, 5, 8, 12] as const).includes(Number(cfg.buffer_segundos) as 0)
        ? (Number(cfg.buffer_segundos) as ConfigAgente["buffer_segundos"])
        : CONFIG_INICIAL.buffer_segundos,
      partir: bool(cfg.partir, CONFIG_INICIAL.partir),
      oir_audio: bool(cfg.oir_audio, CONFIG_INICIAL.oir_audio),
      ver_imagen: bool(cfg.ver_imagen, CONFIG_INICIAL.ver_imagen),
      solo_horario: bool(cfg.solo_horario, CONFIG_INICIAL.solo_horario),
      parar_con_humano: bool(cfg.parar_con_humano, CONFIG_INICIAL.parar_con_humano),
      parar_sin_avance: bool(cfg.parar_sin_avance, CONFIG_INICIAL.parar_sin_avance),
      max_sin_avance: Math.max(2, Math.min(30, Number(cfg.max_sin_avance) || CONFIG_INICIAL.max_sin_avance)),
      firmar: bool(cfg.firmar, CONFIG_INICIAL.firmar),
      motor: uno(cfg.motor, ["economico", "equilibrado", "avanzado"] as const, "equilibrado"),
      sin_tokens: {
        modo: uno(sinTokens.modo, ["nada", "flujo", "notificar"] as const, "nada"),
        ...(texto(sinTokens.flujo_id, 64) ? { flujo_id: texto(sinTokens.flujo_id, 64) } : {}),
        ...(texto(sinTokens.telefono, 20) ? { telefono: texto(sinTokens.telefono, 20).replace(/\D/g, "") } : {}),
      },
    },
  };
}

/** Lo que se guarda en la base (sin id ni cuenta). */
export function filaDeAgente(a: Agente) {
  return {
    name: a.name,
    avatar_url: a.avatar_url,
    is_default: a.is_default,
    is_active: a.is_active,
    instrucciones: a.instrucciones,
    habilidades: a.habilidades,
    seguimientos: a.seguimientos,
    conocimiento: a.conocimiento,
    campos: a.campos,
    archivos: a.archivos,
    configuracion: a.configuracion,
  };
}

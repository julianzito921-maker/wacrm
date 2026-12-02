/**
 * Marcas internas del agente: se quitan del texto antes de mandarlo.
 *   [[HABILIDAD:id]]      → habilidad a ejecutar
 *   [[DATO:campo=valor]]  → dato a guardar en el contacto
 */
const HABILIDAD = /\[\[\s*HABILIDAD\s*:\s*([\w-]+)(?:\s*@\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?)?\s*\]\]/gi;
const DATO = /\[\[\s*DATO\s*:\s*([a-z0-9_]+)\s*=\s*([^\]]{1,300})\]\]/gi;

export function separarMarcasAgente(texto: string): {
  texto: string;
  habilidades: string[];
  datos: Array<{ campo: string; valor: string }>;
  /** «El día que el lead diga»: id → fecha (AAAA-MM-DD) y hora opcional. */
  fechas: Record<string, { fecha: string; hora?: string }>;
} {
  const habilidades: string[] = [];
  const datos: Array<{ campo: string; valor: string }> = [];
  const fechas: Record<string, { fecha: string; hora?: string }> = {};
  const limpio = texto
    .replace(HABILIDAD, (_, id: string, fecha?: string, hora?: string) => {
      if (!habilidades.includes(id)) habilidades.push(id);
      if (fecha) fechas[id] = { fecha, ...(hora ? { hora: hora.padStart(5, "0") } : {}) };
      return "";
    })
    .replace(DATO, (_, campo: string, valor: string) => {
      const v = valor.trim();
      if (v && !datos.some((d) => d.campo === campo.toLowerCase())) datos.push({ campo: campo.toLowerCase(), valor: v });
      return "";
    })
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { texto: limpio, habilidades, datos, fechas };
}

/** ¿Está dentro de la ventana de un follow-up? (hora y día de México) */
export function dentroDeVentana(
  ahora: Date,
  s: { dias: number[]; desde: string; hasta: string },
  zona = "America/Mexico_City",
): boolean {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: zona,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(ahora);
  const valor = (t: string) => partes.find((p) => p.type === t)?.value ?? "";
  const dia = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(valor("weekday"));
  if (s.dias.length && !s.dias.includes(dia)) return false;
  const hhmm = `${valor("hour").replace("24", "00")}:${valor("minute")}`;
  return hhmm >= s.desde && hhmm <= s.hasta;
}

/** Minutos de espera de un follow-up. */
export function minutosDeEspera(s: { esperar: number; unidad: "minutes" | "hours" }): number {
  return s.unidad === "hours" ? s.esperar * 60 : s.esperar;
}

/**
 * Fecha y hora de México → instante UTC. Sin hora: 10:00. Devuelve null
 * si la fecha no es válida. (CDMX no tiene horario de verano desde 2022:
 * UTC-6 fijo.)
 */
export function instanteMexico(fecha: string, hora = "10:00"): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  const h = /^(\d{1,2}):(\d{2})$/.exec(hora);
  if (!m || !h) return null;
  const [anio, mes, dia, hh, mm] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(h[1]), Number(h[2])];
  if (mes < 1 || mes > 12 || dia < 1 || hh > 23 || mm > 59) return null;
  // Rechaza fechas que no existen (31 de febrero, etc.).
  if (new Date(Date.UTC(anio, mes - 1, dia)).getUTCDate() !== dia) return null;
  return new Date(Date.UTC(anio, mes - 1, dia, hh + 6, mm));
}

/** Hoy en México (AAAA-MM-DD), para decírselo al modelo. */
export function hoyEnMexico(ahora = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit" }).format(ahora);
}

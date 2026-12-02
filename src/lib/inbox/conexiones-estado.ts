/**
 * Estado de los números de WhatsApp para la barra de la bandeja.
 *
 * La bandeja antes miraba solo `whatsapp_config` (la tabla vieja, de un
 * número por cuenta) y decía «WhatsApp no está conectado» aunque la cuenta
 * tuviera números en `whatsapp_connections` (islas, D-API, Botcake). Ahora
 * la fuente es `whatsapp_connections`, igual que el resto del CRM.
 */

export interface ConexionBandeja {
  id: string;
  name: string | null;
  phone_number: string | null;
  display_phone_number: string | null;
  phone_number_id: string | null;
  status: string | null;
  active: boolean | null;
  badge_color: string | null;
  health_status: string | null;
  health_reason: string | null;
}

/** Columnas que el navegador puede leer (grants 089/098). */
export const COLUMNAS_CONEXION_BANDEJA =
  "id, name, phone_number, display_phone_number, phone_number_id, status, active, badge_color, health_status, health_reason";

export type EstadoConexion = "conectada" | "con_problema" | "desconectada";

/** Por dónde entra el número: lo dice el prefijo del phone_number_id. */
export function viaDeConexion(phoneNumberId: string | null | undefined): string {
  const id = phoneNumberId ?? "";
  if (id.startsWith("botcake:")) return "Botcake";
  if (id.startsWith("dapi:cloud-")) return "D-API oficial";
  if (id.startsWith("dapi:")) return "D-API (QR)";
  return "API oficial";
}

/** +52 1 56 5253 7283 a partir de lo que haya guardado. */
export function numeroVisible(c: Pick<ConexionBandeja, "display_phone_number" | "phone_number">): string {
  const crudo = (c.display_phone_number || c.phone_number || "").replace(/\D/g, "");
  if (!crudo) return "";
  if (crudo.startsWith("521") && crudo.length === 13) {
    return `+52 1 ${crudo.slice(3, 5)} ${crudo.slice(5, 9)} ${crudo.slice(9)}`;
  }
  if (crudo.startsWith("52") && crudo.length === 12) {
    return `+52 ${crudo.slice(2, 4)} ${crudo.slice(4, 8)} ${crudo.slice(8)}`;
  }
  return `+${crudo}`;
}

const SALUD_MALA = new Set(["warning", "restricted", "blocked", "banned", "flagged"]);

export function estadoDeConexion(c: Pick<ConexionBandeja, "status" | "health_status">): EstadoConexion {
  if (c.status !== "connected") return "desconectada";
  if (c.health_status && SALUD_MALA.has(c.health_status.toLowerCase())) return "con_problema";
  return "conectada";
}

/**
 * Lo que muestra la barra: los números activos (los apagados a mano no
 * cuentan) y si hay al menos uno conectado. Sin ninguno → aviso.
 */
export function resumenConexiones(filas: ConexionBandeja[]): {
  activas: Array<ConexionBandeja & { estado: EstadoConexion; via: string; numero: string }>;
  hayConectada: boolean;
} {
  const activas = filas
    .filter((c) => c.active !== false)
    .map((c) => ({
      ...c,
      estado: estadoDeConexion(c),
      via: viaDeConexion(c.phone_number_id),
      numero: numeroVisible(c),
    }));
  return { activas, hayConectada: activas.some((c) => c.estado !== "desconectada") };
}

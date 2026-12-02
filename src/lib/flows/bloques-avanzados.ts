import type { ConditionRule } from './types';

/** Une reglas con Y/O. Puro para poder probarlo sin base de datos. */
export function combinarCondiciones(
  resultados: boolean[],
  logic: 'all' | 'any' = 'all',
): boolean {
  if (resultados.length === 0) return false;
  return logic === 'any' ? resultados.some(Boolean) : resultados.every(Boolean);
}

export interface SalidaIa {
  respuesta: string;
  salida: string | null;
}

/**
 * DeepSeek puede devolver el JSON limpio o dentro de un bloque Markdown.
 * Si no hay JSON válido, todo el texto es la respuesta y no hay salida.
 */
export function parsearSalidaIa(texto: string): SalidaIa {
  const limpio = texto.replace(/```(?:json)?/gi, '').trim();
  const inicio = limpio.indexOf('{');
  const fin = limpio.lastIndexOf('}');
  if (inicio >= 0 && fin > inicio) {
    try {
      const json = JSON.parse(limpio.slice(inicio, fin + 1)) as {
        respuesta?: unknown;
        salida?: unknown;
        route?: unknown;
      };
      return {
        respuesta:
          typeof json.respuesta === 'string'
            ? json.respuesta
            : typeof json.route === 'string'
              ? limpio
              : limpio,
        salida:
          typeof json.salida === 'string'
            ? json.salida
            : typeof json.route === 'string'
              ? json.route
              : null,
      };
    } catch {
      // Sigue el fallback.
    }
  }
  return { respuesta: texto.trim(), salida: null };
}

/** Cadena de transferencias: máximo 5 y sin repetir el destino. */
export function puedeTransferir(
  cadena: unknown,
  targetFlowId: string,
  maximo = 5,
): boolean {
  const previos = Array.isArray(cadena)
    ? cadena.filter((x): x is string => typeof x === 'string')
    : [];
  return previos.length < maximo && !previos.includes(targetFlowId);
}

/** Las reglas viejas (una sola) se normalizan al formato nuevo. */
export function reglasDeCondicion(cfg: {
  rules?: ConditionRule[];
  subject?: ConditionRule['subject'];
  subject_key?: string;
  operator?: ConditionRule['operator'];
  value?: string;
}): ConditionRule[] {
  if (cfg.rules && cfg.rules.length > 0) return cfg.rules;
  if (!cfg.subject || !cfg.subject_key || !cfg.operator) return [];
  return [
    {
      id: 'legacy',
      subject: cfg.subject,
      subject_key: cfg.subject_key,
      operator: cfg.operator,
      value: cfg.value,
    },
  ];
}

/** Conexión de un handle de ai_block a un nodo destino. */
export function aplicarConexionAiBlock(
  cfg: Record<string, unknown>,
  sourceHandle: string,
  targetKey: string,
): Record<string, unknown> | null {
  if (sourceHandle.startsWith('cond:')) {
    const id = sourceHandle.slice('cond:'.length);
    const condiciones = Array.isArray(cfg.conditions)
      ? (cfg.conditions as Array<Record<string, unknown>>)
      : [];
    if (!condiciones.some((c) => c.id === id)) return null;
    return {
      conditions: condiciones.map((c) =>
        c.id === id ? { ...c, next_node_key: targetKey } : c,
      ),
    };
  }
  if (sourceHandle === 'receipt') return { receipt_next: targetKey };
  if (sourceHandle === 'clabe_wrong') return { clabe_wrong_next: targetKey };
  if (sourceHandle === 'name_wrong') return { name_wrong_next: targetKey };
  if (sourceHandle === 'fallback') return { fallback_next: targetKey };
  if (sourceHandle === 'error') return { error_next: targetKey };
  return null;
}

/** Máximo de caracteres del prompt de una condición (como Leona). */
export const MAX_PROMPT_CONDICION = 200;
/** Máximo de condicionales por bloque (como Leona). */
export const MAX_CONDICIONES_IA = 10;

/**
 * Salidas del bloque de IA en el orden de Leona: comprobante válido
 * arriba, luego sus validaciones, las condicionales por prioridad, la
 * predeterminada y la falla. Lo usan el lienzo y el armado de aristas.
 */
export function salidasBloqueIa(cfg: {
  conditions?: Array<{ id?: string; label?: string; next_node_key?: string }>;
  identify_receipt?: boolean;
  validate_clabe?: boolean;
  validate_beneficiario?: boolean;
  receipt_next?: string;
  clabe_wrong_next?: string;
  name_wrong_next?: string;
  fallback_label?: string;
  fallback_next?: string;
  error_next?: string;
}): Array<{ id: string; label: string; target?: string }> {
  const out: Array<{ id: string; label: string; target?: string }> = [];
  if (cfg.identify_receipt) {
    out.push({ id: 'receipt', label: 'Comprobante válido', target: cfg.receipt_next });
    if (cfg.validate_clabe) out.push({ id: 'clabe_wrong', label: 'CLABE incorrecta', target: cfg.clabe_wrong_next });
    if (cfg.validate_beneficiario) out.push({ id: 'name_wrong', label: 'Nombre incorrecto', target: cfg.name_wrong_next });
  }
  for (const c of cfg.conditions ?? []) {
    if (typeof c.id === 'string' && c.id) out.push({ id: `cond:${c.id}`, label: c.label || c.id, target: c.next_node_key });
  }
  out.push({ id: 'fallback', label: cfg.fallback_label?.trim() || 'Predeterminada', target: cfg.fallback_next });
  out.push({ id: 'error', label: 'Falla', target: cfg.error_next });
  return out;
}

/** Quita acentos y deja letras para comparar nombres. */
function normalizarNombre(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * El nombre del comprobante coincide si todas las palabras del nombre
 * esperado aparecen (en cualquier orden). Se prueba el beneficiario y,
 * si no, el ordenante, como hace Leona.
 */
export function nombreCoincide(esperado: string, ...candidatos: Array<string | null | undefined>): boolean {
  const palabras = normalizarNombre(esperado).split(' ').filter((p) => p.length > 1);
  if (palabras.length === 0) return true;
  return candidatos.some((c) => {
    const n = ` ${normalizarNombre(c ?? '')} `;
    return n.trim() !== '' && palabras.every((p) => n.includes(` ${p} `));
  });
}

/** Los últimos 4 dígitos de la CLABE/cuenta esperada coinciden con el comprobante. */
export function clabeCoincide(esperada: string, ultimosDelComprobante: string | null | undefined): boolean {
  const e = esperada.replace(/\D/g, '').slice(-4);
  if (!e) return true;
  return (ultimosDelComprobante ?? '').replace(/\D/g, '').slice(-4) === e;
}

/**
 * Salida del bloque cuando llega un comprobante válido: primero las
 * validaciones (CLABE, luego nombre), después «comprobante válido».
 * Devuelve null si no hay comprobante o la salida no está conectada.
 */
export function salidaComprobante(
  cfg: {
    validate_clabe?: boolean;
    expected_clabe?: string;
    validate_beneficiario?: boolean;
    expected_beneficiario?: string;
    receipt_next?: string;
    clabe_wrong_next?: string;
    name_wrong_next?: string;
  },
  lectura: { ultimos_digitos_destino?: string | null; beneficiario?: string | null; ordenante?: string | null },
): { salida: 'receipt' | 'clabe_wrong' | 'name_wrong'; next?: string } {
  if (cfg.validate_clabe && cfg.expected_clabe && !clabeCoincide(cfg.expected_clabe, lectura.ultimos_digitos_destino)) {
    return { salida: 'clabe_wrong', next: cfg.clabe_wrong_next };
  }
  if (
    cfg.validate_beneficiario &&
    cfg.expected_beneficiario &&
    !nombreCoincide(cfg.expected_beneficiario, lectura.beneficiario, lectura.ordenante)
  ) {
    return { salida: 'name_wrong', next: cfg.name_wrong_next };
  }
  return { salida: 'receipt', next: cfg.receipt_next };
}

// ------------------------------------------------------------
// Bloque de IA: prompt y ruteo. Compartidos por el motor y por el
// simulador del editor, para que la prueba use el MISMO prompt.
// ------------------------------------------------------------

interface CfgBloqueIa {
  prompt?: string;
  conditions?: Array<{ id: string; label: string; prompt?: string; next_node_key: string }>;
  receipt_next?: string;
  fallback_next: string;
}

/**
 * Instrucción de sistema del bloque de IA. Con condicionales, la IA
 * clasifica por prioridad (la primera que se cumpla gana, como Leona) y
 * solo si ninguna se cumple responde con el prompt / comportamiento.
 */
export function promptSistemaBloqueIa(cfg: CfgBloqueIa): string {
  const condiciones = cfg.conditions ?? [];
  const base = cfg.prompt?.trim() || 'Responde al cliente de forma breve y amable.';
  if (condiciones.length === 0) {
    return `${base}
Devuelve SOLO JSON con la forma {"respuesta":"texto para el cliente","salida":"default"}.`;
  }
  const lista = condiciones
    .map((c, i) => `${i + 1}. salida "${c.id}": ${(c.prompt?.trim() || c.label || c.id).slice(0, MAX_PROMPT_CONDICION)}`)
    .join('\n');
  return `${base}

CONDICIONALES (en orden de prioridad; elige la PRIMERA que se cumpla con el último mensaje del cliente):
${lista}

Si se cumple una condicional, devuelve {"respuesta":"","salida":"<id de esa salida>"}.
Si no se cumple ninguna, responde al cliente siguiendo las instrucciones de arriba y devuelve {"respuesta":"texto para el cliente","salida":"default"}.
Devuelve SOLO ese JSON.`;
}

/**
 * «Mensaje enviado al modelo»: reemplaza {{last_user_message}} (y su
 * alias de Leona {{last_message}}) por lo que escribió el cliente y las
 * {{vars.x}} por las del flujo. Vacío = el último mensaje del cliente.
 */
export function mensajeParaModelo(
  plantilla: string | undefined,
  textoCliente: string,
  vars: Record<string, unknown>,
): string {
  const base = plantilla?.trim() ? plantilla : '{{last_user_message}}';
  const conCliente = base.replace(/\{\{\s*(?:vars\.)?last_(?:user_)?message\s*\}\}/g, () => textoCliente);
  return conCliente.replace(/\{\{vars\.([a-zA-Z0-9_.]+)\}\}/g, (_, k: string) => {
    const v = vars[k];
    return v === undefined || v === null ? '' : String(v);
  });
}

/** La condicional que eligió el modelo (por id o por nombre de salida), o null. */
export function condicionElegida<T extends { id: string; label: string }>(
  condiciones: T[] | undefined,
  salida: string | null,
): T | null {
  const s = String(salida ?? '').trim().toLowerCase();
  if (!s || s === 'default') return null;
  return (condiciones ?? []).find((c) => c.id.toLowerCase() === s || c.label.toLowerCase() === s) ?? null;
}

/** Nodo al que sigue el bloque de IA según la salida que eligió el modelo. */
export function destinoBloqueIa(
  cfg: CfgBloqueIa,
  salida: string | null,
  comprobanteValido = false,
): string {
  if (comprobanteValido && cfg.receipt_next) return cfg.receipt_next;
  return condicionElegida(cfg.conditions, salida)?.next_node_key || cfg.fallback_next;
}

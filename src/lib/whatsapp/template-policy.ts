/**
 * Política de plantillas (Commerce Policy) como ADVERTENCIA.
 *
 * No bloquea el envío: Meta tiene la última palabra y una lista rígida
 * genera falsos positivos (p. ej. una farmacia que envía UTILITY con
 * «medicamento»). El CRM avisa, sugiere y deja decidir al humano.
 */

import type { TemplatePayload } from "./template-validators";

export interface AvisoPolitica {
  code: "commerce_term" | "marketing_without_opt_out" | "regla_meta";
  term?: string;
  category?: string;
  /** Solo en «regla_meta»: el aviso ya escrito en español. */
  mensaje?: string;
}

const TERMINOS: Array<{ category: string; terms: string[] }> = [
  {
    category: "armas",
    terms: ["arma", "armas", "pistola", "pistolas", "rifle", "rifles", "municion", "municiones", "explosivo", "explosivos", "bomba", "bombas"],
  },
  {
    category: "drogas",
    terms: ["cocaina", "heroina", "metanfetamina", "droga", "drogas"],
  },
  {
    category: "tabaco",
    terms: ["cigarro", "cigarros", "tabaco", "vape", "vapeo", "nicotina"],
  },
  {
    category: "adulto",
    terms: ["pornografia", "escort", "contenido adulto", "sexo explicito"],
  },
  {
    category: "apuestas",
    terms: ["casino", "apuesta", "apuestas", "loteria", "tragamonedas"],
  },
  {
    category: "falsificados",
    terms: ["falsificado", "replica", "imitacion de marca", "copia de marca"],
  },
  {
    category: "especies",
    terms: ["marfil", "especie protegida", "animal exotico"],
  },
];

function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function contieneTermino(texto: string, termino: string): boolean {
  const t = normalizar(texto);
  const term = normalizar(termino);
  return new RegExp(`(^|[^a-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(t);
}

export function tieneBotonBaja(
  buttons: TemplatePayload["buttons"] | undefined,
): boolean {
  if (!buttons?.length) return false;
  return buttons.some((b) => {
    const text = b.text ?? "";
    const id = (b as { id?: string }).id ?? "";
    return (
      b.type === "QUICK_REPLY" &&
      /dejar de recibir|darse de baja|baja|stop|unsubscribe/i.test(`${text} ${id}`)
    );
  });
}

/** Devuelve avisos; nunca lanza. */
export function analizarPlantilla(payload: TemplatePayload): AvisoPolitica[] {
  const avisos: AvisoPolitica[] = [];
  const texto = [
    payload.header_content,
    payload.body_text,
    payload.footer_text,
    ...(payload.buttons ?? []).map((b) => b.text),
  ]
    .filter(Boolean)
    .join("\n");

  for (const grupo of TERMINOS) {
    for (const term of grupo.terms) {
      if (contieneTermino(texto, term)) {
        avisos.push({ code: "commerce_term", term, category: grupo.category });
        break;
      }
    }
  }

  if (payload.category === "Marketing" && !tieneBotonBaja(payload.buttons)) {
    avisos.push({ code: "marketing_without_opt_out" });
  }

  for (const mensaje of reglasMeta(payload)) avisos.push({ code: "regla_meta", mensaje });

  return avisos;
}

// ------------------------------------------------------------
// Reglas de Meta que más rechazan o recategorizan (investigación del
// 01-dic-2026: doc oficial de categorías y componentes + guías de BSP).
// Son avisos, no bloqueos.
// ------------------------------------------------------------

/** Palabras que convierten una UTILITY en MARKETING (Meta la recategoriza). */
const PROMOCIONALES = [
  "descuento", "promo", "promocion", "oferta", "gratis", "regalo", "cupon", "rebaja",
  "aprovecha", "ultimos", "ultimas", "solo hoy", "por tiempo limitado", "compra ya",
  "compralo", "no te lo pierdas", "2x1", "envio gratis", "black friday", "buen fin",
];

/** Promesas de salud o resultado garantizado: Meta las marca como engañosas. */
const PROMESAS = [
  "garantizado", "garantizada", "100% efectivo", "resultados en", "bajar de peso",
  "baja de peso", "adelgazar", "adelgaza", "quema grasa", "sin dieta", "sin ejercicio",
  "kilos en", "cura", "milagro", "milagroso", "elimina la grasa",
];

const ACORTADORES = /\b(bit\.ly|tinyurl\.com|cutt\.ly|t\.co|goo\.gl|is\.gd|shorturl\.at|wa\.me|rebrand\.ly)\b/i;

export function reglasMeta(payload: TemplatePayload): string[] {
  const out: string[] = [];
  const cuerpo = (payload.body_text ?? "").trim();
  const todo = [payload.header_content, cuerpo, payload.footer_text].filter(Boolean).join("\n");

  if (/^\{\{[^}]+\}\}/.test(cuerpo) || /\{\{[^}]+\}\}[\s.!?¡¿,;:]*$/.test(cuerpo)) {
    out.push("El cuerpo no puede empezar ni terminar con una variable: pon texto antes y después de {{…}}.");
  }
  if (/\}\}\s*\{\{/.test(cuerpo)) {
    out.push("Hay dos variables seguidas ({{1}}{{2}}): sepáralas con texto, Meta las rechaza.");
  }
  const variables = (cuerpo.match(/\{\{[^}]+\}\}/g) ?? []).length;
  const palabras = cuerpo.replace(/\{\{[^}]+\}\}/g, " ").split(/\s+/).filter(Boolean).length;
  if (variables > 0 && palabras < variables * 3) {
    out.push("Mucha variable y poco texto: Meta pide que el texto deje claro qué irá en cada variable.");
  }

  if (payload.category === "Utility") {
    const promo = PROMOCIONALES.find((t) => contieneTermino(todo, t));
    if (promo || /\d+\s?%/.test(todo)) {
      out.push(
        `Tiene lenguaje de promoción («${promo ?? "%"}»): como UTILITY Meta la aprobará como MARKETING (más cara) y, si se repite, limita tus plantillas de utilidad. Quita la promo o márcala como Marketing.`,
      );
    }
  }

  const promesa = PROMESAS.find((t) => contieneTermino(todo, t));
  if (promesa) {
    out.push(
      `«${promesa}»: Meta trata como engañosas las promesas de salud, peso o resultado garantizado. Habla del producto, no del resultado en el cuerpo.`,
    );
  }

  if (ACORTADORES.test(todo) || (payload.buttons ?? []).some((b) => ACORTADORES.test(String((b as { url?: string }).url ?? "")))) {
    out.push("Usa tu dominio completo: los acortadores (bit.ly, etc.) y los enlaces wa.me se rechazan.");
  }

  const letras = todo.replace(/\{\{[^}]+\}\}/g, "").replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, "");
  const mayus = letras.replace(/[^A-ZÁÉÍÓÚÑ]/g, "").length;
  if (letras.length >= 40 && mayus / letras.length > 0.3) {
    out.push("Demasiadas MAYÚSCULAS: Meta lo toma como spam. Escribe normal y resalta con *negritas*.");
  }
  if (/([!¡?¿])\1{2,}/.test(todo)) {
    out.push("Signos repetidos (!!!, ???): quítalos, suben el riesgo de rechazo.");
  }
  if (/^(hola|hey|que tal)?[\s!¡.,]*\{\{[^}]+\}\}?[\s!¡.,]*$/i.test(cuerpo) || palabras < 4) {
    out.push("Texto demasiado corto o genérico: Meta lo aprueba como MARKETING o lo rechaza. Di de qué se trata.");
  }
  return out;
}

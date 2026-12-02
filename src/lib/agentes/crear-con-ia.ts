/**
 * «Crear con IA» de Leona: arma un agente con lo que la cuenta ya tiene.
 *   - Conocimiento interno: los textos del flujo de la oferta y los chats
 *     recientes de los contactos con una etiqueta (p. ej. «pagado»).
 *   - Link del sitio: el texto de la landing.
 *   - Algo más: lo que escribe el dueño.
 * Si se elige un flujo, el agente lleva la habilidad «cuando acepte
 * pagar → dispara ese flujo». Gasta saldo de IA de la cuenta.
 */
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { loadAiConfig } from "@/lib/ai/config";
import { generateReply } from "@/lib/ai/generate";
import { isDeliverableUrl } from "@/lib/webhooks/ssrf";
import { normalizarAgente, type Agente } from "./tipos";

type Db = ReturnType<typeof supabaseAdmin>;

export interface PedidoCrearConIa {
  interno: boolean;
  sitio?: string;
  flujo_id?: string;
  etiqueta?: string;
  extra?: string;
}

const MAX_FUENTE = 12_000;
const CLAVES_NO_TEXTO = /(_next|_key|_id|^id$|url|^next_node_key$|^var_key$)/i;

/** Textos que el cliente ve en un flujo (mensajes, preguntas, prompts). */
export function textosDeNodos(nodos: Array<{ node_type: string; config: unknown }>): string[] {
  const out: string[] = [];
  const visitar = (v: unknown, clave = "") => {
    if (typeof v === "string") {
      const t = v.trim();
      if (t.length >= 12 && !CLAVES_NO_TEXTO.test(clave) && !/^https?:\/\//.test(t)) out.push(t);
    } else if (Array.isArray(v)) {
      v.forEach((x) => visitar(x, clave));
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) visitar(x, k);
    }
  };
  for (const n of nodos) visitar(n.config);
  return [...new Set(out)];
}

/** Texto legible de un HTML (sin scripts, estilos ni etiquetas). */
export function textoDeHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/^ +| +$/gm, "")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

async function leerSitio(url: string): Promise<string> {
  if (!/^https:\/\//i.test(url) || !(await isDeliverableUrl(url))) {
    throw new Error("El link debe ser https y público.");
  }
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(12_000), headers: { "User-Agent": "Mozilla/5.0 (CRM agente)" } });
  if (!res.ok) throw new Error(`El sitio respondió ${res.status}.`);
  const html = (await res.text()).slice(0, 400_000);
  return textoDeHtml(html).slice(0, MAX_FUENTE);
}

async function leerFlujo(db: Db, accountId: string, flowId: string): Promise<{ nombre: string; textos: string }> {
  const { data: flujo } = await db.from("flows").select("id, name").eq("id", flowId).eq("account_id", accountId).maybeSingle();
  if (!flujo) throw new Error("El flujo no es de esta cuenta.");
  const { data: nodos } = await db.from("flow_nodes").select("node_type, config").eq("flow_id", flowId);
  const textos = textosDeNodos((nodos ?? []) as Array<{ node_type: string; config: unknown }>).join("\n---\n");
  return { nombre: String((flujo as { name: string }).name), textos: textos.slice(0, MAX_FUENTE) };
}

async function leerChatsDeEtiqueta(db: Db, accountId: string, etiqueta: string): Promise<string> {
  const { data: tag } = await db.from("tags").select("id").eq("account_id", accountId).eq("name", etiqueta).maybeSingle();
  if (!tag) return "";
  const { data: ct } = await db
    .from("contact_tags")
    .select("contact_id")
    .eq("tag_id", (tag as { id: string }).id)
    .order("created_at", { ascending: false })
    .limit(8);
  const contactos = ((ct ?? []) as Array<{ contact_id: string }>).map((x) => x.contact_id);
  if (!contactos.length) return "";
  const { data: convs } = await db.from("conversations").select("id").eq("account_id", accountId).in("contact_id", contactos).limit(8);
  const partes: string[] = [];
  for (const c of (convs ?? []) as Array<{ id: string }>) {
    const { data: msgs } = await db
      .from("messages")
      .select("sender_type, content_text")
      .eq("conversation_id", c.id)
      .order("created_at", { ascending: false })
      .limit(24);
    const chat = ((msgs ?? []) as Array<{ sender_type: string; content_text: string | null }>)
      .reverse()
      .filter((m) => m.content_text)
      .map((m) => `${m.sender_type === "customer" ? "Cliente" : "Nosotros"}: ${String(m.content_text).slice(0, 300)}`)
      .join("\n");
    if (chat) partes.push(chat);
  }
  return partes.join("\n=====\n").slice(0, MAX_FUENTE);
}

const INSTRUCCION = `Eres experto en ventas por WhatsApp en México. Con el material de abajo, arma un agente de IA que atienda a los clientes.
Devuelve SOLO un JSON con esta forma exacta:
{"name":"nombre corto del agente","funcion":"máx. 120 caracteres","que_hace":"1-2 frases","objetivo":"sell|schedule|answer|qualify","cliente":"quién es el cliente","estilo":"vendedor|soporte|consultivo|desenfadado","ejemplos":["mensaje 1","mensaje 2","mensaje 3"],"reglas":"reglas del negocio en viñetas cortas","nunca_hablar":"temas prohibidos","conocimiento":"todo lo que el agente debe saber de la oferta: producto, qué incluye, precio exacto, formas de pago, entrega, preguntas frecuentes y objeciones con su respuesta","habilidades":[{"situacion":"situación del cliente","accion":"transfer_human|apply_label|close_conversation","etiqueta":"solo si accion=apply_label"}]}
Reglas: los ejemplos son mensajes de 2-3 renglones con 1 emoji y 1 sola pregunta, en el tono de los chats reales si los hay. Usa SOLO precios y datos que aparezcan en el material; si falta algo, no lo inventes. Nada de promesas de resultado garantizado. Máximo 4 habilidades.`;

/** Arma el agente (sin guardarlo). Lanza con un mensaje claro si falta material o IA. */
export async function armarAgenteConIa(accountId: string, pedido: PedidoCrearConIa): Promise<Agente> {
  const db = supabaseAdmin();
  const config = await loadAiConfig(db, accountId, { requireActive: false });
  if (!config) throw new Error("Configura la clave de IA de la cuenta primero (pestaña Configuración).");

  const fuentes: string[] = [];
  let flujoNombre = "";
  if (pedido.flujo_id) {
    const f = await leerFlujo(db, accountId, pedido.flujo_id);
    flujoNombre = f.nombre;
    if (pedido.interno && f.textos) fuentes.push(`MENSAJES DEL FLUJO «${f.nombre}» (la oferta):\n${f.textos}`);
  }
  if (pedido.interno && pedido.etiqueta?.trim()) {
    const chats = await leerChatsDeEtiqueta(db, accountId, pedido.etiqueta.trim());
    if (chats) fuentes.push(`CHATS REALES DE CLIENTES CON LA ETIQUETA «${pedido.etiqueta.trim()}» (copia el tono que funcionó):\n${chats}`);
  }
  if (pedido.sitio?.trim()) fuentes.push(`TEXTO DEL SITIO ${pedido.sitio.trim()}:\n${await leerSitio(pedido.sitio.trim())}`);
  if (pedido.extra?.trim()) fuentes.push(`LO QUE DICE EL DUEÑO:\n${pedido.extra.trim().slice(0, 3000)}`);
  if (!fuentes.length) throw new Error("Elige al menos una fuente: un flujo, una etiqueta, el link del sitio o escribe algo.");

  const { text } = await generateReply({
    config,
    systemPrompt: INSTRUCCION,
    messages: [{ role: "user", content: fuentes.join("\n\n") }],
  });
  const crudo = (text ?? "").replace(/```(?:json)?/gi, "");
  const json = JSON.parse(crudo.slice(crudo.indexOf("{"), crudo.lastIndexOf("}") + 1)) as Record<string, unknown>;

  const habilidades: Array<Record<string, unknown>> = (Array.isArray(json.habilidades) ? json.habilidades : [])
    .slice(0, 4)
    .map((h: Record<string, unknown>, i: number) => ({ ...h, id: `ia${i + 1}`, cuando: "now", respuesta: "before", activa: true }));
  if (pedido.flujo_id) {
    habilidades.unshift({
      id: "pagar",
      situacion: "la persona acepta comprar, pregunta cómo pagar o pide los datos de pago",
      accion: "trigger_flow",
      flujo_id: pedido.flujo_id,
      cuando: "now",
      respuesta: "before",
      activa: true,
    });
  }
  return normalizarAgente({
    name: json.name,
    avatar_url: "emoji:🦁",
    instrucciones: {
      funcion: json.funcion || (flujoNombre ? `Agente de «${flujoNombre}»` : ""),
      que_hace: json.que_hace,
      objetivo: json.objetivo,
      cliente: json.cliente,
      estilo: json.estilo,
      ejemplos: json.ejemplos,
      reglas: json.reglas,
      nunca_hablar: json.nunca_hablar,
      emojis: true,
      prompt: "",
    },
    conocimiento: json.conocimiento,
    habilidades,
    account_id: accountId,
  });
}

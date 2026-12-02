import crypto from 'node:crypto'

/**
 * Botcake (botcake.io, de Pancake) como PUENTE: el número vive en Botcake
 * (API oficial de WhatsApp) y el CRM hace todo lo demás (flujos, IA,
 * inbox, ventas). Botcake no responde nada por su cuenta.
 *
 * La conexión vive en `whatsapp_connections` como cualquier otra:
 *   - `phone_number_id` = `botcake:<page_id>` (ej. `botcake:waba_1448…`)
 *   - `access_token`    = clave de la API pública de la página (cifrada;
 *                         Botcake → Configuración → Integraciones → API)
 *   - `verify_token`    = secreto de la URL de entrada (cifrado)
 *   - `app_secret`      = secreto con el que se firma el payload traducido
 *                         antes de pasarlo al webhook de Meta (cifrado)
 *
 * Entrada: en Botcake, «Mensaje de bienvenida» y «Respuesta
 * predeterminada» tienen un único bloque JSON API que hace POST a
 * `/api/whatsapp/botcake/<id>/<secreto>` con este cuerpo (el texto va al
 * final a propósito: Botcake lo pega sin escapar y así se puede rescatar):
 *
 *   {"psid":"{{psid}}","nombre":"{{user_full_name}}","telefono":"{{phone}}",
 *    "anuncio":"{{ad_id}}","texto":"{{last_text_input}}"}
 *
 * Salida: `POST /pages/<page_id>/flows/send_content` (formato «dynamic
 * block» v2). Doc: https://developers.botcake.io/#/ y
 * https://docs.pancake.biz/botcake/st-f7/st-p1
 *
 * Límites conocidos: Botcake no devuelve id de mensaje ni avisa de
 * entregado/leído; solo pasa texto de la clienta (no fotos ni audios);
 * las plantillas de Meta no se mandan por aquí.
 */

export const BOTCAKE_BASE = 'https://botcake.io/api/public_api/v1'
const PREFIJO = 'botcake:'

export class BotcakeError extends Error {
  readonly httpStatus: number
  constructor(message: string, httpStatus: number) {
    super(message)
    this.name = 'BotcakeError'
    this.httpStatus = httpStatus
  }
}

export function esBotcake(phoneNumberId: string | null | undefined): boolean {
  return typeof phoneNumberId === 'string' && phoneNumberId.startsWith(PREFIJO)
}

export function phoneNumberIdDePagina(pageId: string): string {
  return `${PREFIJO}${pageId}`
}

export function paginaDe(phoneNumberId: string): string {
  return phoneNumberId.slice(PREFIJO.length)
}

/** `wa_5215512345678` → `5215512345678` (el wa_id de Meta). */
export function numeroDePsid(psid: string | null | undefined): string {
  if (!psid) return ''
  return psid.replace(/^wa_/, '').replace(/\D/g, '')
}

/** El CRM guarda el wa_id; Botcake identifica a la clienta como `wa_<wa_id>`. */
export function psidDe(to: string): string {
  return `wa_${to.replace(/\D/g, '')}`
}

async function llamar(apiKey: string, ruta: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${BOTCAKE_BASE}${ruta}`, {
    method: 'POST',
    headers: { 'access-token': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const texto = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = texto ? (JSON.parse(texto) as Record<string, unknown>) : {}
  } catch {
    json = {}
  }
  if (!res.ok || json.success === false) {
    const msg =
      (typeof json.message === 'string' && json.message) ||
      (typeof json.error === 'string' && json.error) ||
      `Botcake error: ${res.status}${texto && !json.success ? ` ${texto.slice(0, 200)}` : ''}`
    throw new BotcakeError(msg, res.ok ? 502 : res.status)
  }
  return json
}

/** Botcake no devuelve id del mensaje enviado: se inventa uno estable. */
function idNuevo(): string {
  return `botcake-${crypto.randomUUID()}`
}

async function enviarContenido(args: {
  apiKey: string
  phoneNumberId: string
  to: string
  mensajes: Array<Record<string, unknown>>
}): Promise<{ messageId: string }> {
  await llamar(args.apiKey, `/pages/${encodeURIComponent(paginaDe(args.phoneNumberId))}/flows/send_content`, {
    psid: psidDe(args.to),
    data: { version: 'v2', content: { messages: args.mensajes } },
  })
  return { messageId: idNuevo() }
}

export async function enviarTexto(args: {
  apiKey: string
  phoneNumberId: string
  to: string
  text: string
}): Promise<{ messageId: string }> {
  return enviarContenido({ ...args, mensajes: [{ type: 'text', text: args.text }] })
}

export type TipoMediaBotcake = 'image' | 'video' | 'document' | 'audio' | 'sticker'

export async function enviarMedia(args: {
  apiKey: string
  phoneNumberId: string
  to: string
  kind: TipoMediaBotcake
  link: string
  caption?: string
}): Promise<{ messageId: string }> {
  const tipo =
    args.kind === 'document' ? 'file' : args.kind === 'sticker' ? 'image' : args.kind
  const mensajes: Array<Record<string, unknown>> = [{ type: tipo, url: args.link }]
  // El bloque dinámico no lleva pie de foto: el texto sale justo después.
  if (args.caption?.trim() && args.kind !== 'audio' && args.kind !== 'sticker') {
    mensajes.push({ type: 'text', text: args.caption.trim() })
  }
  return enviarContenido({ ...args, mensajes })
}

// ============================================================
// Entrada (bloque JSON API de Botcake) → formato de Meta
// ============================================================

export interface EventoBotcake {
  psid: string
  nombre: string
  telefono: string
  anuncio: string
  texto: string
}

function campo(raw: string, nombre: string): string {
  const m = raw.match(new RegExp(`"${nombre}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`))
  if (!m) return ''
  try {
    return JSON.parse(`"${m[1]}"`) as string
  } catch {
    return m[1]
  }
}

/**
 * Lee el cuerpo del bloque JSON API. Botcake pega `{{last_text_input}}`
 * sin escapar, así que un texto con comillas o saltos de línea rompe el
 * JSON: en ese caso el texto se rescata como todo lo que hay entre
 * `"texto":"` y el último `"}`.
 */
export function leerEvento(raw: string): EventoBotcake | null {
  let obj: Record<string, unknown> | null = null
  try {
    const p = JSON.parse(raw)
    if (p && typeof p === 'object' && !Array.isArray(p)) obj = p as Record<string, unknown>
  } catch {
    obj = null
  }
  const s = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
  let ev: EventoBotcake
  if (obj) {
    ev = {
      psid: s(obj.psid),
      nombre: s(obj.nombre),
      telefono: s(obj.telefono),
      anuncio: s(obj.anuncio),
      texto: s(obj.texto),
    }
  } else {
    const i = raw.indexOf('"texto"')
    const resto = i >= 0 ? raw.slice(i).replace(/^"texto"\s*:\s*"/, '') : ''
    const fin = resto.lastIndexOf('"')
    ev = {
      psid: campo(raw, 'psid'),
      nombre: campo(raw, 'nombre'),
      telefono: campo(raw, 'telefono'),
      anuncio: campo(raw, 'anuncio'),
      texto: fin >= 0 ? resto.slice(0, fin) : resto,
    }
  }
  if (!ev.psid) return null
  // Variables que Botcake no pudo llenar llegan tal cual: «{{phone}}».
  for (const k of Object.keys(ev) as Array<keyof EventoBotcake>) {
    if (/^\{\{[a-z_]+\}\}$/i.test(ev[k].trim())) ev[k] = ''
  }
  return ev
}

/**
 * Traduce el aviso de Botcake al cuerpo que manda Meta a su webhook.
 * Devuelve null si no hay número o no hay texto.
 */
export function aWebhookMeta(
  ev: EventoBotcake,
  phoneNumberId: string,
  ahora: number = Date.now(),
): { entry: unknown[] } | null {
  const numero = numeroDePsid(ev.psid) || ev.telefono.replace(/\D/g, '')
  const texto = ev.texto.trim()
  if (!numero || !texto) return null
  const mensaje: Record<string, unknown> = {
    id: `botcake-in-${crypto.randomUUID()}`,
    from: numero,
    timestamp: String(Math.floor(ahora / 1000)),
    type: 'text',
    text: { body: texto },
  }
  if (ev.anuncio) {
    // Igual que Meta en Click-to-WhatsApp: el CRM ya sabe leer `referral`.
    mensaje.referral = { source_type: 'ad', source_id: ev.anuncio }
  }
  return {
    entry: [
      {
        id: phoneNumberId,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '', phone_number_id: phoneNumberId },
              contacts: [{ profile: { name: ev.nombre || undefined }, wa_id: numero }],
              messages: [mensaje],
            },
          },
        ],
      },
    ],
  }
}

// ============================================================
// Plantillas: Botcake las crea y Meta las aprueba (a mano, en Botcake o
// WhatsApp Manager). El CRM las LEE ya aprobadas y las MANDA por aquí.
// ============================================================

async function pedir(apiKey: string, ruta: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${BOTCAKE_BASE}${ruta}`, { headers: { 'access-token': apiKey } })
  const texto = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = texto ? (JSON.parse(texto) as Record<string, unknown>) : {}
  } catch {
    json = {}
  }
  if (!res.ok || json.success === false) {
    throw new BotcakeError(
      (typeof json.message === 'string' && json.message) || `Botcake error: ${res.status}`,
      res.ok ? 502 : res.status,
    )
  }
  return json
}

/**
 * Plantillas de la WABA de la página, ya en el formato de Meta
 * ({id, name, language, status, category, components}). Primero pide a
 * Botcake que las traiga de Meta y luego lee aprobadas, pendientes y
 * rechazadas.
 */
export async function listarPlantillasBotcake(args: {
  apiKey: string
  phoneNumberId: string
}): Promise<Array<Record<string, unknown>>> {
  const pagina = encodeURIComponent(paginaDe(args.phoneNumberId))
  try {
    await pedir(args.apiKey, `/pages/${pagina}/message_templates/sync`)
  } catch {
    /* si falla la sincronización, se lee lo que Botcake ya tenga */
  }
  const vistas = new Map<string, Record<string, unknown>>()
  for (const estado of ['APPROVED', 'PENDING', 'REJECTED', 'PAUSED']) {
    try {
      const json = await pedir(args.apiKey, `/pages/${pagina}/message_templates?status=${estado}`)
      for (const t of (Array.isArray(json.data) ? json.data : []) as Array<Record<string, unknown>>) {
        const clave = `${String(t.id ?? '')}|${String(t.name ?? '')}|${String(t.language ?? '')}`
        if (!vistas.has(clave)) vistas.set(clave, t)
      }
    } catch {
      /* un estado sin plantillas o no soportado no frena */
    }
  }
  return [...vistas.values()]
}

/** Parámetro de envío en el formato de Graph (lo arma template-send-builder). */
type ParamGraph = {
  type: string
  text?: string
  parameter_name?: string
  image?: { link?: string; id?: string }
  video?: { link?: string; id?: string }
  document?: { link?: string; id?: string }
  coupon_code?: string
}
type ComponenteGraph = { type: string; sub_type?: string; index?: string; parameters?: ParamGraph[] }

/**
 * Componentes de envío de Graph → los de Botcake (`send_content`,
 * mensaje `whatsapp_message_template`): parámetros como
 * {key: '{{1}}' | '{{nombre}}', parameter_name?, value}.
 */
export function componentesParaBotcake(componentes: ComponenteGraph[] | undefined): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const botones: Array<Record<string, unknown>> = []
  const aParams = (ps: ParamGraph[] = []) =>
    ps
      .filter((p) => p.type === 'text')
      .map((p, i) => ({
        key: p.parameter_name ? `{{${p.parameter_name}}}` : `{{${i + 1}}}`,
        ...(p.parameter_name ? { parameter_name: p.parameter_name } : {}),
        value: p.text ?? '',
      }))
  for (const c of componentes ?? []) {
    const tipo = c.type.toLowerCase()
    if (tipo === 'header') {
      const p = c.parameters?.[0]
      const media = p?.image ?? p?.video ?? p?.document
      if (p && media) {
        out.push({ type: 'HEADER', format: p.type.toUpperCase(), url: media.link ?? '', ...(media.id ? { fb_id: media.id } : {}) })
      } else {
        out.push({ type: 'HEADER', format: 'TEXT', params: aParams(c.parameters) })
      }
    } else if (tipo === 'body') {
      out.push({ type: 'BODY', params: aParams(c.parameters) })
    } else if (tipo === 'button') {
      const index = Number(c.index ?? 0)
      const p = c.parameters?.[0]
      if (c.sub_type === 'copy_code' && p?.coupon_code) {
        botones.push({ type: 'COPY_CODE', index, coupon_code: p.coupon_code })
      } else if (c.sub_type === 'url' && p?.text !== undefined) {
        botones.push({ type: 'URL', index, params: [{ key: '{{1}}', index, value: p.text }] })
      }
    }
  }
  if (botones.length) out.push({ type: 'BUTTONS', buttons: botones })
  return out
}

/** Manda una plantilla APROBADA por Botcake. Necesita el id de Meta (sincronizar antes). */
export async function enviarPlantillaBotcake(args: {
  apiKey: string
  phoneNumberId: string
  to: string
  templateId: string | null | undefined
  language: string
  category?: string | null
  componentes?: ComponenteGraph[]
}): Promise<{ messageId: string }> {
  if (!args.templateId) {
    throw new BotcakeError('La plantilla no tiene id de Meta: sincroniza las plantillas desde Botcake primero.', 400)
  }
  return enviarContenido({
    apiKey: args.apiKey,
    phoneNumberId: args.phoneNumberId,
    to: args.to,
    mensajes: [
      {
        type: 'whatsapp_message_template',
        template_id: args.templateId,
        language: args.language,
        ...(args.category ? { category: String(args.category).toUpperCase() } : {}),
        components: componentesParaBotcake(args.componentes),
      },
    ],
  })
}

/**
 * Apaga el puente: despublica la respuesta predeterminada de la página
 * (la que manda cada mensaje al CRM). Se usa al retirar un número baneado.
 */
export async function apagarPuenteBotcake(args: { apiKey: string; phoneNumberId: string }): Promise<void> {
  await llamar(args.apiKey, `/pages/${encodeURIComponent(paginaDe(args.phoneNumberId))}/default_reply`, {
    update: { is_published: false },
  })
}

/** Respuesta vacía del bloque JSON API: Botcake no manda nada. */
export const RESPUESTA_VACIA = { version: 'v2', content: { messages: [] } } as const

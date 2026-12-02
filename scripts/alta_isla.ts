// Alta de una ISLA de WhatsApp (portafolio propio + app propia + usuario del
// sistema propio + token propio) como conexión del CRM.
//
// Lo de Meta (portafolio, WABA, número, app, usuario del sistema, token,
// webhook de la app) lo hace Julián A MANO. Este script solo:
//   1. REVISA (por defecto, solo lectura): token, app, WABA, número, webhook
//      de la app y que el número no exista ya en el CRM. No cambia nada.
//   2. Con --conectar (cuando Julián lo decide): /register con PIN,
//      /subscribed_apps de la WABA y guarda la conexión cifrada (token y
//      app_secret propios) en whatsapp_connections.
// Nunca imprime el token ni el app_secret.
//
// Uso (desde wacrm\):
//   railway run --service wacrm npx tsx --tsconfig tsconfig.json scripts/alta_isla.ts islas/<nombre>.json
//   railway run --service wacrm npx tsx --tsconfig tsconfig.json scripts/alta_isla.ts islas/<nombre>.json --conectar
// Plantilla del archivo: islas/ejemplo.json (la carpeta islas/ no se sube a git).

import { readFileSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'
import { encrypt } from '../src/lib/whatsapp/encryption'
import { emparejarConexionEnMeta, pinValido } from '../src/lib/whatsapp/conexion-meta'
import { getPhoneNumberHealth } from '../src/lib/whatsapp/meta-api'
import { parseQualityRating } from '../src/lib/whatsapp/phone-health'

const GRAPH = 'https://graph.facebook.com/v21.0'
const WEBHOOK_URL =
  (process.env.APP_URL || 'https://wacrm-production-e3cd4a64.up.railway.app').replace(/\/$/, '') +
  '/api/whatsapp/webhook'

interface Isla {
  nombre: string // nombre visible de la conexión en el CRM
  account_id: string // cuenta del CRM (producto) a la que se conecta
  portafolio: string // solo informativo
  app_id: string
  app_secret: string
  token: string // token permanente del usuario del sistema de ESTE portafolio
  waba_id: string
  phone_number_id?: string // si falta y la WABA tiene 1 número, se toma ese
  pin: string // PIN de 6 dígitos de verificación en dos pasos
  verify_token: string // el mismo que se pone en el webhook de la app
  color?: string
}

type Db = any
type Estado = 'ok' | 'falla' | 'pendiente'
const filas: Array<{ estado: Estado; texto: string }> = []
const anotar = (estado: Estado, texto: string) => filas.push({ estado, texto })

async function graph(path: string, token: string): Promise<any> {
  const sep = path.includes('?') ? '&' : '?'
  const r = await fetch(`${GRAPH}/${path}${sep}access_token=${encodeURIComponent(token)}`)
  return r.json().catch(() => ({ error: { message: `HTTP ${r.status}` } }))
}

function leerIsla(ruta: string): Isla {
  const isla = JSON.parse(readFileSync(ruta, 'utf8')) as Isla
  const faltan = (['nombre', 'account_id', 'app_id', 'app_secret', 'token', 'waba_id', 'pin', 'verify_token'] as const)
    .filter((k) => !String(isla[k] ?? '').trim() || String(isla[k]).startsWith('PEGAR'))
  if (faltan.length) throw new Error(`faltan datos en ${ruta}: ${faltan.join(', ')}`)
  if (!pinValido(isla.pin)) throw new Error('el pin debe ser de 6 dígitos')
  return isla
}

async function revisar(isla: Isla, db: Db): Promise<string | null> {
  const tokenApp = `${isla.app_id}|${isla.app_secret}`

  // 1. Token: válido, de esta app, sin caducidad, con permisos y con la WABA.
  const d = await graph(`debug_token?input_token=${encodeURIComponent(isla.token)}`, tokenApp)
  const info = d.data ?? {}
  if (d.error) {
    anotar('falla', `app_id/app_secret: Meta los rechazó (${d.error.message})`)
  } else if (!info.is_valid) {
    anotar('falla', `token: NO válido (${info.error?.message ?? 'sin detalle'})`)
  } else {
    anotar(String(info.app_id) === String(isla.app_id) ? 'ok' : 'falla',
      `token de la app ${info.app_id} (esperada ${isla.app_id})`)
    anotar(info.expires_at === 0 ? 'ok' : 'falla',
      info.expires_at === 0 ? 'token permanente (no caduca)' : `token CADUCA (${new Date(info.expires_at * 1000).toISOString()}): genera uno de usuario del sistema`)
    const scopes: string[] = info.scopes ?? []
    for (const s of ['whatsapp_business_messaging', 'whatsapp_business_management']) {
      anotar(scopes.includes(s) ? 'ok' : 'falla', `permiso ${s}`)
    }
    const gestion = (info.granular_scopes ?? []).find((g: any) => g.scope === 'whatsapp_business_management')
    const objetivos: string[] = gestion?.target_ids ?? []
    anotar(!objetivos.length || objetivos.includes(isla.waba_id) ? 'ok' : 'falla',
      `el token tiene asignada la WABA ${isla.waba_id}` + (objetivos.length ? ` (asignadas: ${objetivos.join(', ')})` : ''))
  }

  // 2. WABA y número.
  const nums = await graph(`${isla.waba_id}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating,status,name_status`, isla.token)
  let phoneId = isla.phone_number_id?.trim() || null
  if (nums.error) {
    anotar('falla', `WABA ${isla.waba_id}: ${nums.error.message} (¿es el WABA ID real y no la «Messaging account»?)`)
  } else {
    const lista: any[] = nums.data ?? []
    if (!phoneId && lista.length === 1) phoneId = lista[0].id
    const num = lista.find((n) => n.id === phoneId)
    if (!num) {
      anotar('falla', `número: ${phoneId ?? '(sin phone_number_id)'} no está en la WABA. Números: ${lista.map((n) => `${n.id} ${n.display_phone_number}`).join(' · ') || 'ninguno'}`)
    } else {
      anotar('ok', `número ${num.display_phone_number} · «${num.verified_name}» · nombre ${num.name_status} · calidad ${num.quality_rating} · ${num.status}`)
      if (num.name_status === 'DECLINED') anotar('falla', 'Meta RECHAZÓ el nombre visible: cámbialo antes de conectar')
    }
  }

  // 3. Webhook de la app (lo configura Julián en developers.facebook.com).
  const subs = await graph(`${isla.app_id}/subscriptions`, tokenApp)
  const wa = (subs.data ?? []).find((s: any) => s.object === 'whatsapp_business_account')
  if (!wa) {
    anotar('pendiente', `webhook de la app sin configurar: URL ${WEBHOOK_URL}, token de verificación = verify_token del archivo, campo «messages»`)
  } else {
    anotar(wa.callback_url === WEBHOOK_URL ? 'ok' : 'pendiente', `webhook → ${wa.callback_url} (debe ser ${WEBHOOK_URL})`)
    const campos = (wa.fields ?? []).map((f: any) => f.name)
    anotar(campos.includes('messages') && wa.active ? 'ok' : 'pendiente',
      `webhook activo con campo «messages» (campos: ${campos.join(', ') || 'ninguno'})`)
  }

  // 4. WABA suscrita a la app (lo hace --conectar).
  const sa = await graph(`${isla.waba_id}/subscribed_apps`, isla.token)
  const suscrita = (sa.data ?? []).some((a: any) => String(a.whatsapp_business_api_data?.id ?? a.id) === String(isla.app_id))
  anotar(suscrita ? 'ok' : 'pendiente', suscrita ? 'WABA suscrita a la app' : 'WABA aún no suscrita a la app (lo hace --conectar)')

  // 5. CRM.
  const { data: cuenta } = await db.from('accounts').select('id, name').eq('id', isla.account_id).maybeSingle()
  anotar(cuenta ? 'ok' : 'falla', cuenta ? `cuenta del CRM «${(cuenta as any).name}»` : `la cuenta ${isla.account_id} no existe en el CRM`)
  if (phoneId) {
    const { data: ya } = await db.from('whatsapp_connections').select('id, account_id').eq('phone_number_id', phoneId).maybeSingle()
    anotar(ya ? 'pendiente' : 'ok', ya ? `el número YA está conectado en el CRM (conexión ${(ya as any).id})` : 'el número no existe todavía en el CRM')
  }
  return phoneId
}

async function conectar(isla: Isla, phoneId: string, db: Db) {
  const health = await getPhoneNumberHealth({ phoneNumberId: phoneId, accessToken: isla.token })
  const emparejado = await emparejarConexionEnMeta({
    phoneNumberId: phoneId, wabaId: isla.waba_id, accessToken: isla.token, pin: isla.pin,
  })
  if (!emparejado.ok) throw new Error(`Meta no aceptó la suscripción de la WABA: ${emparejado.error}`)
  if (emparejado.errorRegistro) console.log(`⚠️  /register falló: ${emparejado.errorRegistro} (se guarda desconectada; corrige el PIN y vuelve a correr)`)

  const { count } = await db.from('whatsapp_connections').select('id', { count: 'exact', head: true }).eq('account_id', isla.account_id)
  const quality = parseQualityRating(health.quality_rating)
  const limite = health.whatsapp_business_manager_messaging_limit ?? null
  const ahora = new Date().toISOString()
  const { data, error } = await db.from('whatsapp_connections').insert({
    account_id: isla.account_id,
    name: isla.nombre,
    phone_number: health.display_phone_number ?? null,
    display_phone_number: health.display_phone_number ?? null,
    phone_number_id: phoneId,
    waba_id: isla.waba_id,
    access_token: encrypt(isla.token),
    verify_token: encrypt(isla.verify_token),
    app_secret: encrypt(isla.app_secret),
    status: emparejado.errorRegistro ? 'disconnected' : 'connected',
    quality_rating: health.quality_rating ?? null,
    whatsapp_business_manager_messaging_limit: limite,
    messaging_limit_tier: limite,
    messaging_limit_updated_at: ahora,
    health_status: quality === 'RED' ? 'restricted' : quality === 'YELLOW' ? 'warning' : 'healthy',
    restriction_scope: quality === 'RED' ? 'mass' : null,
    last_health_event_at: ahora,
    badge_color: /^#[0-9a-fA-F]{6}$/.test(isla.color ?? '') ? isla.color : '#6366f1',
    is_default: (count ?? 0) === 0,
    active: true,
    last_synced_at: ahora,
  } as never).select('id').single()
  if (error) throw new Error(`no se guardó la conexión: ${error.message}`)
  console.log(`✅ Conexión guardada: ${(data as any).id} · ${health.display_phone_number} · ${emparejado.registrada ? 'registrado' : 'sin registrar'} · WABA suscrita`)
}

;(async () => {
  const [ruta, bandera] = process.argv.slice(2)
  if (!ruta) throw new Error('uso: scripts/alta_isla.ts islas/<nombre>.json [--conectar]')
  const isla = leerIsla(ruta)
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

  console.log(`\nIsla «${isla.nombre}» · portafolio ${isla.portafolio ?? '?'} · app ${isla.app_id} · WABA ${isla.waba_id}\n`)
  const phoneId = await revisar(isla, db)
  const icono = { ok: '✅', falla: '❌', pendiente: '⏳' } as const
  for (const f of filas) console.log(`${icono[f.estado]} ${f.texto}`)

  const fallas = filas.filter((f) => f.estado === 'falla').length
  const yaConectado = filas.some((f) => f.texto.startsWith('el número YA está conectado'))
  if (bandera !== '--conectar') {
    console.log(`\n${fallas ? `❌ ${fallas} falla(s): corrígelas en Meta antes de conectar.` : '✅ Listo para conectar: vuelve a correr con --conectar.'}`)
    return
  }
  if (fallas || !phoneId) throw new Error('no se conecta: hay fallas arriba')
  if (yaConectado) { console.log('\nNada que hacer: el número ya está en el CRM.'); return }
  await conectar(isla, phoneId, db)
  console.log('\nSiguiente: si el webhook de la app sale ⏳, configúralo en developers.facebook.com y vuelve a correr sin --conectar para confirmar todo en ✅.')
})().catch((e) => { console.error('❌', e instanceof Error ? e.message : e); process.exit(1) })

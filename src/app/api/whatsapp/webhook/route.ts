import { NextResponse, after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption'
import { getMediaUrl } from '@/lib/whatsapp/meta-api'
import { mirrorInboundMedia } from '@/lib/whatsapp/mirror-inbound-media'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import {
  hasUsableIdentity,
  identityDisplayName,
  resolveInboundIdentity,
  type WaContactPayload,
  type WaIdentity,
} from '@/lib/whatsapp/wa-identity'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound'
import {
  verifyMetaWebhookSignature,
  verifyTokenMatches,
} from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { resumeAwaitingReply, runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { flujoEsDuenoDelMensaje } from '@/lib/flows/convivencia'
import { mensajeParaFlujo } from '@/lib/flows/entrante'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { loadAiConfig } from '@/lib/ai/config'
import { leerImagen, orquestadorActivo } from '@/lib/ai/comprension/vision'
import { estadoPorEntrante, marcarConsentimiento } from '@/lib/messaging/estado'
import { cancelarCorridasPorBaja } from '@/lib/messaging/opt-out'
import {
  handleHealthWebhookChange,
  isHealthWebhookField,
} from '@/lib/whatsapp/health-webhook'
import { responderConAgente } from '@/lib/agente/responder'
import { cancelarPendientes } from '@/lib/messaging/cola-store'
import { tienePagoPendiente } from '@/lib/ventas/comprobante'
import { transcribirNotaDeVozDeCuenta } from '@/lib/ai/transcribe'
import { procesarComprobante } from '@/lib/ventas/comprobante'
import { marcarPagaManana } from '@/lib/ventas/paga-manana'
import { agendarRecordatorioPago } from '@/lib/ventas/paga-en'
import { guardarReferenciaAnuncio, type ReferenciaAnuncio } from '@/lib/ventas/conversiones'
import { reclamarCodigoDeEnlace } from '@/lib/tracking/attribution'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import {
  applyBroadcastRecipientStatus,
  flagBroadcastReply,
} from '@/lib/whatsapp/broadcast-recipient-webhook'
import {
  handleTemplateWebhookChange,
  isTemplateWebhookField,
} from '@/lib/whatsapp/template-webhook'
import { applyMessageStatus } from '@/lib/whatsapp/message-status-sync'

// The `after()` callback in POST runs within this route's max duration.
// Inbound processing can fan out to per-media Meta verification calls, so
// give it headroom beyond the platform default (Vercel clamps this to the
// plan's ceiling). Tune as needed.
export const maxDuration = 60

// Lazy-initialized to avoid build-time crash when env vars are missing
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

/**
 * Etapa 2 del orquestador: mira la foto que mandó la clienta y devuelve una
 * frase con lo que se ve, para que el agente (y quien atienda la bandeja)
 * puedan responder sobre ella. Se apaga sola cuando el pago está pendiente
 * —ese caso lo cubre el lector de comprobantes— y cuando el interruptor
 * `orquestador` está apagado. Nunca lanza.
 */
async function entenderFotoEntrante(args: {
  accountId: string
  conversationId: string
  contactId: string
  messageId: string
  mediaUrl: string | null
  mediaId: string | null
  accessToken: string
  caption: string | null
}) {
  try {
    const db = supabaseAdmin()
    const config = await loadAiConfig(db, args.accountId).catch(() => null)
    if (!orquestadorActivo(config)) return null
    if (await tienePagoPendiente(db, args.contactId)) return null

    return await leerImagen({
      db,
      accountId: args.accountId,
      conversationId: args.conversationId,
      messageId: args.messageId,
      config,
      mediaUrl: args.mediaUrl,
      mediaId: args.mediaId,
      accessToken: args.accessToken,
      caption: args.caption,
    })
  } catch (err) {
    console.warn('[vision] no se pudo entender la foto:', err instanceof Error ? err.message : err)
    return null
  }
}

/** ¿Alguna automatización activa de la cuenta escucha este id de botón? (si no, contesta la IA) */
async function botonDeAutomatizacion(accountId: string, replyId: string): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin()
      .from('automations')
      .select('trigger_config')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .eq('trigger_type', 'interactive_reply')
    if (error) return true // ante la duda, no contestar doble
    return ((data ?? []) as { trigger_config: { reply_ids?: string[] } | null }[]).some(
      (a) => Array.isArray(a.trigger_config?.reply_ids) && a.trigger_config!.reply_ids!.includes(replyId),
    )
  } catch {
    return true
  }
}

interface WhatsAppMessage {
  id: string
  /**
   * Sender's phone number. **Optional since Meta's username rollout** —
   * a sender who has adopted a WhatsApp username and has no recent
   * interaction history with this business arrives with no phone number
   * at all, identified only by `from_user_id` (issue #519). See
   * `@/lib/whatsapp/wa-identity`.
   */
  from?: string
  /** Sender's business-scoped user ID (BSUID). */
  from_user_id?: string
  /** Sender's portfolio-level BSUID. */
  from_parent_user_id?: string
  timestamp: string
  type: string
  text?: { body: string }
  image?: { id: string; mime_type: string; caption?: string }
  video?: { id: string; mime_type: string; caption?: string }
  document?: { id: string; mime_type: string; filename?: string; caption?: string }
  audio?: { id: string; mime_type: string }
  sticker?: { id: string; mime_type: string }
  location?: { latitude: number; longitude: number; name?: string; address?: string }
  reaction?: { message_id: string; emoji: string }
  /**
   * Set when the customer taps a button or list row on an interactive
   * message we sent. `button_reply.id` / `list_reply.id` is whatever id
   * we put on the button/row when sending — the Flows engine uses this
   * to advance the per-contact run.
   */
  interactive?: {
    type: 'button_reply' | 'list_reply' | 'call_permission_reply'
    button_reply?: { id: string; title: string }
    list_reply?: { id: string; title: string; description?: string }
    call_permission_reply?: {
      response: 'accept' | 'reject'
      is_permanent?: boolean
      expiration_timestamp?: number
    }
  }
  /**
   * Set when the customer taps a QUICK_REPLY button on a *template*
   * message — a broadcast, or any template send. Meta uses a different
   * envelope from `interactive` above: `type: 'button'`, the label in
   * `button.text`, and the payload configured on the template's button
   * in `button.payload` (Meta's own template editor doesn't ask for a
   * payload and mirrors the label into it).
   */
  button?: { text?: string; payload?: string }
  /** Present when the customer swipe-replies to one of our messages. */
  context?: { id: string }
  /** Present on the first message after a click-to-WhatsApp ad (ctwa_clid = the click). */
  referral?: ReferenciaAnuncio
}

/** One entry of a failed status's `errors` array, as Meta sends it. */
interface MetaStatusError {
  code: number
  title: string
  message?: string
  error_data?: { details?: string }
  href?: string
}

interface WhatsAppWebhookEntry {
  id: string
  changes: Array<{
    value: {
      messaging_product: string
      metadata: {
        display_phone_number: string
        phone_number_id: string
      }
      contacts?: Array<{
        profile: { name?: string; username?: string }
        /** Absent for a username-only sender — see WhatsAppMessage.from. */
        wa_id?: string
        user_id?: string
        parent_user_id?: string
      }>
      messages?: WhatsAppMessage[]
      statuses?: Array<{
        id: string
        status: string
        timestamp: string
        recipient_id: string
        /**
         * Only present when `status === 'failed'`. Meta's reason for the
         * failure — `code` is a stable numeric error code (e.g. 131049),
         * `title` a short label, `error_data.details` the human-readable
         * explanation. See #535.
         */
        errors?: MetaStatusError[]
      }>
    }
    field: string
  }>
}

// GET - Webhook verification
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const mode = searchParams.get('hub.mode')
    const challenge = searchParams.get('hub.challenge')
    const verifyToken = searchParams.get('hub.verify_token')

    if (mode !== 'subscribe' || !challenge || !verifyToken) {
      return NextResponse.json(
        { error: 'Missing verification parameters' },
        { status: 400 }
      )
    }

    // Fetch legacy configs and new connections: both may hold the
    // verify token used when registering the webhook.
    const [{ data: configs, error: configError }, { data: conexiones }] =
      await Promise.all([
        supabaseAdmin().from('whatsapp_config').select('id, verify_token'),
        supabaseAdmin().from('whatsapp_connections').select('id, verify_token'),
      ])

    if (configError || !configs) {
      console.error('Error fetching configs for verification:', configError)
      return NextResponse.json(
        { error: 'Verification failed' },
        { status: 403 }
      )
    }

    // Check if any config's verify_token matches. Also collect the
    // matching row so we can opportunistically upgrade its token to
    // GCM if it was still in the legacy CBC format.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let matchedConfig: any = null
    for (const config of configs) {
      if (!config.verify_token) continue
      try {
        if (verifyTokenMatches(decrypt(config.verify_token), verifyToken)) {
          matchedConfig = config
          break
        }
      } catch {
        // Malformed / wrong-key token row — skip it and keep checking.
      }
    }

    if (matchedConfig) {
      // Fire-and-forget GCM upgrade. Safe to run on every subscribe
      // since it's a no-op once the column is already GCM.
      if (isLegacyFormat(matchedConfig.verify_token)) {
        void supabaseAdmin()
          .from('whatsapp_config')
          .update({ verify_token: encrypt(verifyToken) })
          .eq('id', matchedConfig.id)
          .then(({ error }: { error: unknown }) => {
            if (error) {
              console.warn(
                '[webhook] verify_token GCM upgrade failed:',
                (error as { message?: string })?.message ?? error,
              )
            }
          })
      }
      // Return challenge as plain text
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain' },
      })
    }

    for (const conn of conexiones ?? []) {
      if (!conn.verify_token) continue
      try {
        if (verifyTokenMatches(decrypt(conn.verify_token as string), verifyToken)) {
          return new Response(challenge, {
            status: 200,
            headers: { 'Content-Type': 'text/plain' },
          })
        }
      } catch {
        // Fila con token ilegible: se ignora.
      }
    }

    return NextResponse.json(
      { error: 'Verification token mismatch' },
      { status: 403 }
    )
  } catch (error) {
    console.error('Error in webhook GET verification:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

// POST - Receive messages
export async function POST(request: Request) {
  // Read raw body first so we can HMAC-verify the exact bytes Meta
  // signed. request.json() would re-encode and break the signature.
  const rawBody = await readCappedBody(request)
  if (rawBody === null) {
    console.warn('[webhook] rejected oversized payload')
    return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  }
  const signature = request.headers.get('x-hub-signature-256')

  // Parse first only to resolve which connection (and therefore which
  // app_secret) signed the payload. The HMAC still runs over the exact
  // raw bytes before anything is processed.
  let body: { entry?: WhatsAppWebhookEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const phoneNumberIdFirma =
    body.entry?.[0]?.changes?.[0]?.value?.metadata?.phone_number_id
  let secretoConexion: string | null = null
  if (phoneNumberIdFirma) {
    const { data: conexion } = await supabaseAdmin()
      .from('whatsapp_connections')
      .select('app_secret')
      .eq('phone_number_id', phoneNumberIdFirma)
      .maybeSingle()
    if (conexion?.app_secret) {
      try {
        secretoConexion = decrypt(conexion.app_secret as string)
      } catch (err) {
        console.warn(
          '[webhook] app_secret de la conexión ilegible:',
          err instanceof Error ? err.message : err,
        )
      }
    }
  }

  if (
    !verifyMetaWebhookSignature(
      rawBody,
      signature,
      secretoConexion ? [secretoConexion] : [],
    )
  ) {
    // 401 (not 200) — we want Meta's delivery dashboard to show failures
    // loudly if a misconfiguration causes signatures to stop matching,
    // rather than silently eating events.
    console.warn('[webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  // Process AFTER the response so we ack Meta within their ~20s timeout
  // (a slow ack triggers Meta retries + duplicate inserts), while still
  // guaranteeing the work runs to completion.
  //
  // This MUST use `after()` rather than a detached `processWebhook(body)`
  // promise: on serverless platforms (we run on Vercel) the function can
  // be frozen or terminated the moment the response is sent, so a floating
  // promise's DB writes are not guaranteed to finish. That dropped a
  // non-deterministic *subset* of inbound messages — contacts/conversations
  // were created but the message insert never landed, leaving conversations
  // that show in the inbox with an empty thread, and no logs to explain it
  // (see issue #301). `after()` hands the callback to the runtime, which
  // keeps the function alive until it resolves (within the route's
  // maxDuration).
  after(async () => {
    try {
      await processWebhook(body)
    } catch (error) {
      console.error('Error processing webhook:', error)
    }
  })

  return NextResponse.json({ status: 'received' }, { status: 200 })
}

async function resolveAccountForPhoneNumber(
  phoneNumberId: string | undefined
): Promise<string | null> {
  if (!phoneNumberId) return null
  const { data: conexion } = await supabaseAdmin()
    .from('whatsapp_connections')
    .select('account_id')
    .eq('phone_number_id', phoneNumberId)
    .maybeSingle()
  if (conexion?.account_id) return conexion.account_id as string

  const { data, error } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phoneNumberId)

  if (error) {
    console.error('Error resolving account for status update:', phoneNumberId, error)
    return null
  }
  if (!data || data.length !== 1) {
    console.error(
      `Status update for phone_number_id ${phoneNumberId} matched ${data?.length ?? 0} configs; message statuses skipped`
    )
    return null
  }
  return data[0].account_id
}

function metaTimestampToIso(timestamp: string): string | null {
  const seconds = Number.parseInt(timestamp, 10)
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null
}

/**
 * WhatsApp Business Calling API: el payload real varía por evento
 * (`connect`, `terminate`, `status`...). Solo actualizamos la sesión de
 * llamada que ya creó el nodo `official_call`; si no existe, se ignora
 * para no inventar llamadas que el CRM no originó.
 */
async function handleCallsWebhook(value: unknown) {
  const v = value as {
    calls?: Array<Record<string, unknown>>
    events?: Array<Record<string, unknown>>
  }
  const eventos = v.calls ?? v.events ?? []
  const db = supabaseAdmin()
  for (const evento of eventos) {
    const callId = String(evento.id ?? evento.call_id ?? '')
    if (!callId) continue
    const estado = String(evento.status ?? evento.event ?? '').toLowerCase()
    const patch: Record<string, unknown> = {
      call_id: callId,
      updated_at: new Date().toISOString(),
      metadata: evento,
    }
    if (estado.includes('connect') || estado.includes('accept')) {
      patch.status = 'calling'
    } else if (estado.includes('terminat') || estado.includes('end')) {
      patch.status = 'completed'
    } else if (estado.includes('fail') || estado.includes('reject')) {
      patch.status = 'failed'
      patch.error_code = String(evento.error_code ?? evento.reason ?? '')
    }
    await db.from('flow_call_sessions').update(patch).eq('call_id', callId)
  }
}

/**
 * Lanza un webhook saliente sin frenar el procesamiento en serie del lote.
 * La promesa queda en `avisos` y processWebhook la espera al final (dentro
 * del `after()`, que solo mantiene viva la función para lo que ve).
 * `dispatchWebhookEvent` nunca lanza; el `.catch` es el cinturón de
 * seguridad para que un aviso tampoco pueda romper el `allSettled`.
 */
function lanzarAviso(
  avisos: Promise<unknown>[],
  tarea: () => Promise<void>,
): Promise<void> {
  const promesa = Promise.resolve()
    .then(tarea)
    .catch((err) => {
      console.error(
        '[webhook] aviso saliente falló:',
        err instanceof Error ? err.message : err,
      )
    })
  avisos.push(promesa)
  return promesa
}

async function processWebhook(body: { entry?: WhatsAppWebhookEntry[] }) {
  if (!body.entry) return

  // Webhooks salientes (estados, conversation.created, message.received)
  // lanzados durante el lote. Se esperan al final, pase lo que pase.
  const avisos: Promise<unknown>[] = []
  try {
    for (const entry of body.entry) {
      for (const change of entry.changes ?? []) {
        // Un change que falla (decrypt, error de BD, payload raro) no debe
        // cortar el resto del lote: Meta ya recibió el 200 y no reintenta.
        try {
          await processChange(entry, change, avisos)
        } catch (err) {
          console.error(
            `[webhook] falló un change (${change?.field ?? 'sin field'}); se sigue con el resto del lote:`,
            err instanceof Error ? err.message : err,
          )
        }
      }
    }
  } finally {
    await Promise.allSettled(avisos)
  }
}

async function processChange(
  entry: WhatsAppWebhookEntry,
  change: WhatsAppWebhookEntry['changes'][number],
  avisos: Promise<unknown>[],
) {
  // Template-lifecycle events (status / quality / components
  // updates from Meta) come in on a different change.field and
  // have a different value shape — route them through the
  // dedicated handler. Skip the messaging branches below so we
  // don't try to read message-shaped fields off a template event.
  // `entry.id` is the WABA id for template events — the handler
  // needs it to resolve the owning account when the template has
  // no local row yet (#534).
  //
  // message_template_quality_update es de los DOS manejadores: el de
  // plantillas escribe quality_score (lee new_quality_score y crea la fila
  // si falta) y el de salud pausa broadcasts si quedó en RED. Antes ganaba
  // solo el de salud, que leía el campo equivocado y guardaba todo GREEN.
  // Va primero el de plantillas para que la fila exista al pausar.
  const esPlantilla = isTemplateWebhookField(change.field)
  const esSalud = isHealthWebhookField(change.field)
  if (esPlantilla) {
    try {
      await handleTemplateWebhookChange(
        {
          field: change.field,
          value: change.value as unknown,
          wabaId: entry.id,
        },
        supabaseAdmin(),
      )
    } catch (err) {
      console.error(
        `[webhook] falló el manejador de plantillas (${change.field}):`,
        err instanceof Error ? err.message : err,
      )
    }
  }
  if (esSalud) {
    await handleHealthWebhookChange({
      field: change.field as Parameters<typeof handleHealthWebhookChange>[0]['field'],
      value: change.value as unknown,
      wabaId: entry.id,
    })
  }
  if (esPlantilla || esSalud) return

  // Eventos de la WhatsApp Business Calling API (llamada conectada,
  // terminada, etc.). Se guardan en `flow_call_sessions`; el nodo
  // official_call ya se reanuda con la respuesta de permiso.
  if (change.field === 'calls') {
    await handleCallsWebhook(change.value as unknown)
    return
  }

  const value = change.value

  // Handle status updates
  if (value.statuses) {
    const statusAccountId = await resolveAccountForPhoneNumber(
      value.metadata?.phone_number_id
    )
    for (const status of value.statuses) {
      try {
        await handleStatusUpdate(status, statusAccountId, avisos)
      } catch (err) {
        console.error(
          `[webhook] falló el estado ${status?.id ?? '?'}; se sigue con el resto:`,
          err instanceof Error ? err.message : err,
        )
      }
    }
  }

  // Handle incoming messages
  if (!value.messages || !value.contacts) return

  const phoneNumberId = value.metadata.phone_number_id

  // Resolver la conexión por phone_number_id. Las conexiones nuevas
  // viven en whatsapp_connections; whatsapp_config queda como
  // respaldo de una release para no cortar números ya existentes.
  const { data: conexion } = await supabaseAdmin()
    .from('whatsapp_connections')
    .select('id, account_id, access_token, status')
    .eq('phone_number_id', phoneNumberId)
    .maybeSingle()

  let accountId: string | null = null
  let senderUserId: string | null = null
  let decryptedAccessToken: string | null = null
  let connectionId: string | null = null
  let mirrorMedia = true

  if (conexion?.account_id && conexion.access_token) {
    const { data: cuenta } = await supabaseAdmin()
      .from('accounts')
      .select('owner_user_id')
      .eq('id', conexion.account_id)
      .maybeSingle()
    if (cuenta?.owner_user_id) {
      try {
        decryptedAccessToken = decrypt(conexion.access_token as string)
      } catch (err) {
        // Token ilegible (ENCRYPTION_KEY distinta): se registra y se corta
        // solo este change; no se cae a whatsapp_config para no abrir un
        // hilo duplicado sin connection_id.
        console.error(
          '[webhook] token de la conexión ilegible; mensajes de este change descartados:',
          phoneNumberId,
          err instanceof Error ? err.message : err,
        )
        return
      }
      accountId = conexion.account_id as string
      senderUserId = cuenta.owner_user_id as string
      connectionId = conexion.id as string
    }
  }

  if (!accountId || !senderUserId || !decryptedAccessToken) {
    const { data: configRows, error: configError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('*')
      .eq('phone_number_id', phoneNumberId)

    if (configError) {
      console.error(
        'Error fetching whatsapp_config for phone_number_id:',
        phoneNumberId,
        configError
      )
      return
    }
    if (!configRows || configRows.length === 0) {
      console.error('No config found for phone_number_id:', phoneNumberId)
      return
    }
    if (configRows.length > 1) {
      console.error(
        `Multiple configs (${configRows.length}) found for phone_number_id:`,
        phoneNumberId,
        '— inbound message dropped. Resolve duplicates so each number maps to a single account.',
        'Account owners:',
        configRows.map((r: { account_id: string; user_id: string }) => `${r.account_id} (admin ${r.user_id})`)
      )
      return
    }
    const config = configRows[0]
    accountId = config.account_id as string
    senderUserId = config.user_id as string
    try {
      decryptedAccessToken = decrypt(config.access_token as string)
    } catch (err) {
      console.error(
        '[webhook] token de whatsapp_config ilegible; mensajes de este change descartados:',
        phoneNumberId,
        err instanceof Error ? err.message : err,
      )
      return
    }
    connectionId = null
    mirrorMedia = config.mirror_inbound_media !== false
  }

  for (let i = 0; i < value.messages.length; i++) {
    const message = value.messages[i]
    const contact = value.contacts[i] || value.contacts[0]

    // Un mensaje que falla no debe dejar mudos a los siguientes del lote.
    try {
      await processMessage(
        message,
        contact,
        accountId,
        senderUserId,
        decryptedAccessToken,
        mirrorMedia,
        connectionId,
        avisos
      )
    } catch (err) {
      console.error(
        `[webhook] falló el mensaje ${message?.id ?? '?'}; se sigue con el resto:`,
        err instanceof Error ? err.message : err,
      )
    }
  }
}

async function handleStatusUpdate(
  status: {
    id: string
    status: string
    timestamp: string
    recipient_id: string
    errors?: MetaStatusError[]
  },
  accountId: string | null,
  /** Webhooks salientes pendientes del lote (ver lanzarAviso). */
  avisos: Promise<unknown>[]
) {
  // Meta's reason for a failed send (#535). Only read on `failed`; a
  // later non-failed status for the same wamid leaves the error
  // columns alone rather than clearing them, so the reason survives.
  const failure =
    status.status === 'failed' && status.errors?.[0]
      ? {
          code: status.errors[0].code,
          title: status.errors[0].title,
          details: status.errors[0].error_data?.details ?? null,
        }
      : null

  if (failure) {
    console.warn(
      `WhatsApp message ${status.id} failed: [${failure.code}] ${failure.title}` +
        (failure.details ? ` — ${failure.details}` : '')
    )
  }

  const advancedMessages = accountId
    ? await applyMessageStatus(supabaseAdmin(), accountId, {
        wamid: status.id,
        status: status.status,
        failure,
        statusAt: metaTimestampToIso(status.timestamp),
      })
    : []

  // Webhook fan-out for this status change happens at the END of this
  // handler (after the broadcast mirror below), so a slow subscriber
  // endpoint can't delay the broadcast_recipients update.

  // 2) Mirror onto broadcast_recipients via whatsapp_message_id
  //    (added in migration 003). The aggregate trigger on
  //    broadcast_recipients re-derives the parent broadcast's
  //    sent/delivered/read/failed counts automatically.
  await applyBroadcastRecipientStatus(supabaseAdmin(), {
    whatsappMessageId: status.id,
    status: status.status,
    occurredAt: new Date(parseInt(status.timestamp) * 1000).toISOString(),
    failure,
  })

  // 3) Webhook fan-out for messages we store (inbox / API sends).
  //    Runs last so a slow subscriber can't delay the mirrors above, y
  //    sin await: se lanza y processWebhook lo espera al final del lote,
  //    así un suscriptor lento no frena los estados ni mensajes siguientes.
  if (!accountId) return
  for (const advanced of advancedMessages) {
    lanzarAviso(avisos, () =>
      dispatchWebhookEvent(
        supabaseAdmin(),
        accountId,
        'message.status_updated',
        {
          whatsapp_message_id: status.id,
          conversation_id: advanced.conversation_id,
          status: status.status,
        }
      )
    )
  }
}

/**
 * Flip the contact's most recent broadcast recipient row to `replied`
 * when it was sent within the reply window and isn't already replied.
 *
 * Runs on a best-effort basis — failures here must not break the
 * main inbound-message flow, so errors are swallowed with a log.
 */
async function flagBroadcastReplyIfAny(accountId: string, contactId: string) {
  try {
    await flagBroadcastReply(supabaseAdmin(), accountId, contactId)
  } catch (err) {
    console.error('flagBroadcastReplyIfAny failed:', err)
  }
}

/**
 * Resolve a Meta-side message_id into the matching internal UUID, scoped
 * to one conversation. Returns null when we never received the parent
 * (e.g. a swipe-reply to a message older than this CRM install).
 */
async function lookupInternalIdByMetaId(
  metaId: string,
  conversationId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin()
    .from('messages')
    .select('id')
    .eq('message_id', metaId)
    .eq('conversation_id', conversationId)
    .maybeSingle()
  if (error) {
    console.error('[webhook] lookupInternalIdByMetaId failed:', error.message)
    return null
  }
  return data?.id ?? null
}

/**
 * Persist an inbound reaction. WhatsApp reactions are not new messages —
 * they're per-(target, actor) state. We upsert / delete on
 * `message_reactions`, never write a row into `messages`.
 *
 * Best-effort: a missing parent (we never received it) is logged and
 * skipped so the webhook still acks 200 to Meta.
 */
async function handleReaction(
  message: WhatsAppMessage,
  conversationId: string,
  contactId: string
) {
  const reaction = message.reaction
  if (!reaction?.message_id) return

  const targetInternalId = await lookupInternalIdByMetaId(
    reaction.message_id,
    conversationId
  )
  if (!targetInternalId) {
    console.warn(
      '[webhook] reaction target message not found; skipping',
      reaction.message_id
    )
    return
  }

  // Empty emoji = removal (per Meta's Cloud API spec).
  if (!reaction.emoji) {
    const { error: delError } = await supabaseAdmin()
      .from('message_reactions')
      .delete()
      .eq('message_id', targetInternalId)
      .eq('actor_type', 'customer')
      .eq('actor_id', contactId)
    if (delError) {
      console.error('[webhook] reaction delete failed:', delError.message)
    }
    return
  }

  const { error: upsertError } = await supabaseAdmin()
    .from('message_reactions')
    .upsert(
      {
        message_id: targetInternalId,
        conversation_id: conversationId,
        actor_type: 'customer',
        actor_id: contactId,
        emoji: reaction.emoji,
      },
      { onConflict: 'message_id,actor_type,actor_id' }
    )
  if (upsertError) {
    console.error('[webhook] reaction upsert failed:', upsertError.message)
  }
}

async function processMessage(
  message: WhatsAppMessage,
  contact: WaContactPayload | undefined,
  // Tenancy. Resolved from the matched whatsapp_config row; every
  // contact / conversation / message row created downstream is
  // stamped with this so any member of the account can see it.
  accountId: string,
  // Sender-of-record for inserts that need a NOT NULL user_id FK
  // (contacts, conversations). Always the admin who saved the
  // WhatsApp config; the choice is arbitrary post-017 but stable.
  configOwnerUserId: string,
  accessToken: string,
  // Per-account opt-out for the inbound-media mirror (migration 039).
  // See parseMessageContent for what it turns off.
  mirrorMedia: boolean,
  /** Conexión de whatsapp_connections (null en filas legacy). */
  connectionId: string | null,
  /** Webhooks salientes pendientes del lote (ver lanzarAviso). */
  avisos: Promise<unknown>[]
) {
  // Phone number OR business-scoped user ID — Meta sends only the
  // latter for a sender who has adopted a WhatsApp username (#519).
  const identity = resolveInboundIdentity(message, contact)
  if (!hasUsableIdentity(identity)) {
    // Neither key present. Creating a row anyway would mean an
    // unreachable contact that can never be matched again, so drop the
    // delivery loudly instead of silently accumulating them.
    console.error(
      '[webhook] inbound message carries neither a phone number nor a BSUID; skipping:',
      message.id
    )
    return
  }

  // Find or create contact
  const contactOutcome = await findOrCreateContact(
    accountId,
    configOwnerUserId,
    identity
  )
  if (!contactOutcome) return
  const contactRecord = contactOutcome.contact

  // Anuncio de origen (clic a WhatsApp): se guarda el ctwa_clid para el evento
  // de compra que luego se manda a Meta. Nunca lanza.
  if (message.referral?.ctwa_clid) {
    await guardarReferenciaAnuncio({ accountId, userId: configOwnerUserId, contactId: contactRecord.id, connectionId, referral: message.referral })
    // Consentimiento (§15): el clic en el anuncio de clic a WhatsApp es la
    // autorización para escribirle por este canal. Queda registrado con su
    // origen, su tipo y su fecha — y nunca pisa una baja.
    await marcarConsentimiento(contactRecord.id, { source: 'META_AD', type: 'marketing' })
  }

  // Find or create conversation
  const convResult = await findOrCreateConversation(
    accountId,
    configOwnerUserId,
    contactRecord.id,
    connectionId
  )
  if (!convResult) return
  const conversation = convResult.conversation

  // Emit conversation.created as soon as the thread is opened — BEFORE
  // the reaction short-circuit below — so a conversation first opened by
  // a reaction still fires the event, and a subscriber always sees the
  // thread open before its first message.received.
  //
  // Se lanza sin await bloqueante (ver lanzarAviso); message.received se
  // encadena a esta promesa para conservar el orden.
  const avisoConversacion = convResult.created
    ? lanzarAviso(avisos, () =>
        dispatchWebhookEvent(supabaseAdmin(), accountId, 'conversation.created', {
          conversation_id: conversation.id,
          contact_id: contactRecord.id,
        })
      )
    : null

  // Reactions short-circuit here — they aren't messages. We never insert
  // into `messages`, never bump unread_count, never update last_message_text.
  // Done before parseMessageContent so the media-URL fetch is skipped.
  if (message.type === 'reaction') {
    await handleReaction(message, conversation.id, contactRecord.id)
    return
  }

  // Parse message content based on type
  const parseado = await parseMessageContent(
    message,
    accessToken,
    mirrorMedia ? { accountId } : null,
    // Etapa 3: las notas de voz se transcriben con DeepSeek ASR (solo español)
    // usando la clave de la cuenta; si el orquestador está apagado, dentro de
    // `transcribirNotaDeVozDeCuenta` se usa el respaldo de siempre.
    async (url, mimeType) =>
      transcribirNotaDeVozDeCuenta({
        db: supabaseAdmin(),
        accountId,
        mediaUrl: url,
        accessToken,
        mimeType,
      })
  )
  const { mediaUrl, mediaType, interactiveReplyId } = parseado
  let contentText = parseado.contentText

  // Enlaces de atribución: si el primer mensaje trae el «#token» del
  // mensaje prellenado, se ata el clic al contacto y se quita del texto
  // para que no ensucie el historial ni los disparadores.
  try {
    const atribucion = await reclamarCodigoDeEnlace({
      accountId,
      userId: configOwnerUserId,
      contactId: contactRecord.id,
      texto: contentText,
    })
    if (atribucion) contentText = atribucion.texto
  } catch (err) {
    console.error(
      '[webhook] no se pudo atribuir el código del enlace:',
      err instanceof Error ? err.message : err
    )
  }

  // Resolve swipe-reply context if present. A missing parent is fine —
  // we just store NULL and the UI renders the message without a quote.
  let replyToInternalId: string | null = null
  if (message.context?.id) {
    replyToInternalId = await lookupInternalIdByMetaId(
      message.context.id,
      conversation.id
    )
    if (!replyToInternalId) {
      console.warn(
        '[webhook] reply context parent not found:',
        message.context.id
      )
    }
  }

  // Insert message — field names MUST match the messages table schema
  // (see supabase/migrations/001_initial_schema.sql):
  //   conversation_id, sender_type, content_type, content_text,
  //   media_url, media_type, template_name, message_id, status,
  //   created_at

  // The messages.content_type CHECK constraint (widened in migration 010
  // to add 'interactive' for button/list taps) allows:
  //   text, image, document, audio, video, location, template, interactive
  // Map incoming WhatsApp types that aren't in that list to the closest
  // allowed value so the INSERT doesn't fail with a constraint error.
  const ALLOWED_CONTENT_TYPES = new Set([
    'text', 'image', 'document', 'audio', 'video',
    'location', 'template', 'interactive',
  ])
  const contentType = ALLOWED_CONTENT_TYPES.has(message.type)
    ? message.type
    : message.type === 'sticker'
      ? 'image'         // stickers are images
      : message.type === 'button'
        ? 'interactive' // template quick-reply tap (issue #478)
        : 'text'        // reaction, unknown → text fallback

  const receivedAt = new Date(parseInt(message.timestamp) * 1000).toISOString()

  // Idempotent insert. Meta retries webhook deliveries (a slow ack, a
  // transient 5xx), and each retry replays the exact same message.id. The
  // unique index on (conversation_id, message_id) added in migration 037
  // makes a replay conflict; `ignoreDuplicates` turns that into an ON
  // CONFLICT DO NOTHING, and the `.select()` then returns the inserted row
  // ONLY on a genuine first insert — an empty result means this delivery
  // was a replay. This is the single idempotency boundary that must sit
  // BEFORE the unread bump and all downstream fan-out below (issue #367).
  const { data: insertedRows, error: msgError } = await supabaseAdmin()
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: 'customer',
        content_type: contentType,
        content_text: contentText,
        media_url: mediaUrl,
        // Meta's MIME type for the attachment (migration 039). Was
        // discarded before, which forced the download path to guess an
        // extension from the fetched blob — impossible to do until the
        // bytes had already been fetched successfully.
        media_type: mediaType,
        message_id: message.id,
        status: 'delivered',
        created_at: receivedAt,
        reply_to_message_id: replyToInternalId,
        // Only populated for content_type='interactive'. Migration 010 added
        // the column; null for every other content_type so existing inserts
        // behave identically.
        interactive_reply_id: interactiveReplyId,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
    )
    .select('id')

  if (msgError) {
    console.error('Error inserting message:', msgError)
    return
  }

  // Replayed delivery: the message already exists, so acknowledge it as a
  // no-op. Returning here is what keeps a retry from double-bumping unread,
  // re-advancing flows, re-firing automations, re-invoking AI handling, and
  // re-dispatching public webhooks (issue #367).
  if (!insertedRows || insertedRows.length === 0) {
    console.info(
      '[webhook] duplicate inbound message ignored (idempotent replay):',
      message.id
    )
    return
  }
  const internalMessageId = insertedRows[0].id as string

  // message.received (API pública): UNA vez por mensaje entrante nuevo,
  // justo después de la frontera de idempotencia, para que salga también
  // cuando contesta el agente autónomo o un flujo (antes esos caminos
  // retornaban antes de llegar al aviso del final). Sin await bloqueante:
  // processWebhook lo espera al final del lote. Va encadenado tras
  // conversation.created para que el suscriptor vea el hilo antes.
  lanzarAviso(avisos, async () => {
    if (avisoConversacion) await avisoConversacion
    await dispatchWebhookEvent(supabaseAdmin(), accountId, 'message.received', {
      conversation_id: conversation.id,
      contact_id: contactRecord.id,
      whatsapp_message_id: message.id,
      content_type: contentType,
      text: contentText,
    })
  })

  // Fase 3: estado de la conversación. Detecta «no me escribas» y «quiero
  // hablar con una persona», y deja la conversación esperando respuesta.
  // Se hace aquí (y no en cada motor) para que valga para todos por igual.
  try {
    const estado = await estadoPorEntrante({
      accountId: conversation.account_id,
      conversationId: conversation.id,
      contactId: conversation.contact_id,
      texto: contentText ?? '',
      botonId: interactiveReplyId,
    })
    // Fase 4: si la clienta contesta (o pide humano, o se da de baja), lo
    // que estuviera esperando en la cola ya no tiene sentido: se cancela.
    const cancelados = await cancelarPendientes(
      conversation.id,
      estado.bajo ? 'opt_out' : estado.humano ? 'human_handoff' : 'user_replied'
    )
    if (estado.bajo) {
      // La baja es global: también se cancelan flujos activos y la cola
      // pendiente de todo el contacto, no solo de esta conversación.
      await cancelarCorridasPorBaja(conversation.contact_id)
      console.info('[webhook] baja voluntaria registrada:', conversation.contact_id)
    } else if (estado.humano) {
      console.info('[webhook] traspaso a humano pedido:', conversation.contact_id)
    } else if (cancelados > 0) {
      console.info('[webhook] cancelados', cancelados, 'mensajes en cola (contestó)')
    }
  } catch (err) {
    console.error(
      '[webhook] no se pudo actualizar el estado de la conversación:',
      err instanceof Error ? err.message : err
    )
  }

  const isFirstInboundMessage = await claimFirstInboundMessage(
    supabaseAdmin(),
    conversation,
    receivedAt
  )

  // Update conversation. The unread bump is done DB-side (migration 037's
  // bump_conversation_on_inbound) rather than as a read-modify-write of the
  // snapshot loaded above: two inbound messages for the same conversation
  // can process concurrently, and computing `snapshot + 1` in the app let
  // both reads see the same value and write the same increment, losing one
  // (issue #369). The RPC increments in a single UPDATE and refreshes the
  // last-message summary in the same statement.
  const { error: convError } = await supabaseAdmin().rpc(
    'bump_conversation_on_inbound',
    {
      p_conversation_id: conversation.id,
      p_last_message_text: contentText || `[${message.type}]`,
    }
  )

  if (convError) {
    console.error('Error updating conversation:', convError)
  }

  // A customer writing again re-opens the thread (issue #409). Kept as a
  // separate conditional statement rather than a `status` field on the
  // update above so the write can be gated on the row's CURRENT status in
  // SQL — see the helper for why that matters.
  // `reabierta` alimenta el flujo estándar «Conversación finalizada».
  const reabierta = await reopenClosedConversation(supabaseAdmin(), conversation)

  // If this contact was a recent broadcast recipient, flag the reply
  // so the broadcast's `replied_count` advances (via the aggregate
  // trigger installed in migration 003).
  await flagBroadcastReplyIfAny(accountId, contactRecord.id)

  // ============================================================
  // Flow runner dispatch.
  //
  // If the runner consumes the message (it either advanced an active
  // run or started a new one), we suppress the `new_message_received`
  // + `keyword_match` automation triggers for this inbound. Customer
  // is navigating the bot menu, not sending a fresh trigger word
  // that should fork into automations.
  //
  // The relationship-level triggers (`new_contact_created`,
  // `first_inbound_message`) still fire even when consumed — those
  // are about WHO is messaging, not what they said.
  //
  // Awaited (not fire-and-forget) because we need the `consumed`
  // result before deciding whether to dispatch automations. The
  // runner has its own try/catch and never throws. Accounts with
  // no active flows take the runner's early-exit "no_match" path
  // basically for free (one indexed SELECT for the active run).
  // ============================================================
  // CONVIVENCIA FLOW BUILDER ↔ IA (22-nov-2026, regla de Julián).
  //
  // El flujo visual va PRIMERO. Si el contacto tiene una corrida activa
  // (aunque el mensaje no avance el flujo, p. ej. durante un Smart Delay o
  // con fallback «ignore») o el mensaje dispara un flujo nuevo, el flujo es
  // dueño del mensaje y aquí se corta: no contestan el agente, ni la IA
  // (tampoco por «mensaje con extra» ni por «botón sin dueño»), ni las
  // automatizaciones, ni el lector de comprobantes, ni «mañana pago».
  // Solo se avisa al webhook público (message.received), que no contesta.
  //
  // Sin corrida activa (o con el flujo ya terminado), el mensaje sigue el
  // camino de siempre: agente → automatizaciones → IA → comprobantes →
  // «mañana pago».
  // ============================================================
  const flowResult = await dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId: contactRecord.id,
    conversationId: conversation.id,
    connectionId,
    message: mensajeParaFlujo(
      message,
      interactiveReplyId,
      contentText,
      parseado.callPermission,
    ),
    isFirstInboundMessage,
    isReopenedConversation: reabierta,
  })
  if (flujoEsDuenoDelMensaje(flowResult)) {
    console.info(
      `[webhook] el flujo atendió este mensaje (${flowResult.outcome ?? 'consumido'}); la IA no contesta`,
    )
    // message.received ya se lanzó tras insertar el mensaje.
    return
  }

  // Etapa 2 (Melissa autónoma): si el agente está encendido para esta
  // cuenta, él lleva la conversación (ya sin flujo de por medio): si
  // atiende, no se disparan automatizaciones ni la IA de texto.
  //
  // El respondedor NUNCA lanza: si algo falla, devuelve `atendio: false` y
  // el camino de siempre sigue como hasta hoy. Es la red de seguridad para
  // que el agente no pueda dejar a nadie mudo.
  const agente = await responderConAgente({
    accountId,
    userId: configOwnerUserId,
    conversationId: conversation.id,
    contactId: contactRecord.id,
    metaMessageId: message.id,
  })
  if (agente.atendio) {
    console.info(
      `[webhook] el agente atendió este mensaje (${agente.motivo ?? "respuesta enviada"})`,
    )
    return
  }

  // Fire any automations that react to this webhook event. All dispatches
  // run here (not earlier) so the contact, conversation, and inbound
  // message all exist before any step — including send_message — runs.
  // Fire-and-forget: a slow or failing automation must not block the
  // webhook's 200 OK response to Meta.
  const inboundText = contentText ?? message.text?.body ?? ''

  // An automation parked at a "wait for reply" Send Buttons / Send List
  // step takes this message as its reply — a tap or typed text — and
  // continues from the step after the send. Like a Flow consuming the
  // message, that suppresses the content-level triggers and AI reply
  // below so the customer doesn't get a second bot answering. Runs
  // BEFORE the trigger dispatch so the message that parks a run can
  // never also resume it. Flows still win: if a flow owned the message
  // the webhook already returned above. Never throws.
  const automationConsumed = await resumeAwaitingReply({
    accountId,
    contactId: contactRecord.id,
    context: {
      message_text: inboundText,
      conversation_id: conversation.id,
      interactive_reply_id: interactiveReplyId ?? undefined,
    },
  })
  const contentConsumed = automationConsumed

  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
    | 'interactive_reply'
  )[] = []
  // Content-level triggers are suppressed when a flow or a waiting
  // automation consumed the message — see the comment blocks above.
  if (!contentConsumed) {
    automationTriggers.push('new_message_received', 'keyword_match')
    // Interactive tap → fire the interactive_reply trigger too (only
    // meaningful when a button/list reply actually arrived). Enables
    // automation-only chained menus; when a Flow owns the menu it will
    // have consumed the reply and this is skipped.
    if (interactiveReplyId) {
      automationTriggers.push('interactive_reply')
    }
  }
  // new_contact_created fires only when the webhook just auto-created the
  // contact row. first_inbound_message fires whenever this is the contact's
  // first-ever customer-sent message — a superset that also catches
  // manually-imported contacts sending for the first time. We dispatch both
  // so users can pick whichever semantic they want; an automation that
  // listens to only one trigger runs only when that trigger matches.
  if (contactOutcome.wasCreated) automationTriggers.unshift('new_contact_created')
  if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')
  // Awaited — not fire-and-forget. We're inside the route's `after()`
  // block, which only keeps the function alive for promises it can see, so
  // a detached dispatch can be frozen part-way through: the log row is
  // inserted, then the steps never run. That is issue #301's failure mode
  // recurring one level down, and it's what issue #409 reported as runs
  // logging zero steps. `runAutomationsForTrigger` owns its own try/catch
  // and never throws; the `.catch` is belt-and-braces so one trigger
  // type's failure can't skip the rest of the loop.
  let automatizacionesAtendieron = 0
  for (const triggerType of automationTriggers) {
    automatizacionesAtendieron += await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId: contactRecord.id,
      context: {
        message_text: inboundText,
        conversation_id: conversation.id,
        // Meta message id: lo usa el indicador «escribiendo…» del embudo.
        message_id: message.id,
        // Only set on interactive taps; drives the interactive_reply
        // trigger's exact-id match.
        interactive_reply_id: interactiveReplyId ?? undefined,
      },
    }).catch((err) => {
      console.error('[automations] dispatch failed:', err)
      return 0
    })
  }

  // Etapa 2: si la clienta manda una foto (y no es un comprobante en curso),
  // se entiende con visión y su resumen queda en el mensaje: así lo ve el
  // agente de IA y también quien atienda la bandeja a mano.
  let textoParaIa = inboundText
  if (
    !contentConsumed &&
    !interactiveReplyId &&
    message.type === 'image' &&
    (message.image?.mime_type ?? '').startsWith('image/')
  ) {
    const lectura = await entenderFotoEntrante({
      accountId,
      conversationId: conversation.id,
      contactId: contactRecord.id,
      messageId: message.id,
      mediaUrl,
      mediaId: message.image?.id ?? null,
      accessToken,
      caption: inboundText.trim() || null,
    })
    if (lectura?.resumen) {
      textoParaIa = `${inboundText.trim() ? `${inboundText.trim()} ` : ''}[imagen: ${lectura.resumen}]`
      // Por el id interno (uuid): message.id es el wamid de Meta y nunca
      // coincidía, así que el resumen de la foto no se guardaba.
      await supabaseAdmin().from('messages').update({ content_text: textoParaIa }).eq('id', internalMessageId)
      console.log(
        `[orquestador] imagen entendida (${lectura.clase}${lectura.cacheada ? ', de caché' : ''}) en ${lectura.latencyMs} ms`,
      )
    }
  }

  // AI auto-reply. Runs only for plain-text inbound the deterministic
  // flow runner did NOT consume (flows win over the LLM), and only when
  // the account has enabled it. Awaited inside `after()` (same reason as
  // the webhook dispatch below); `dispatchInboundToAiReply` owns its
  // eligibility gates + try/catch and never throws.
  // Botones: si ni el embudo ni una automatización atienden el toque (por ejemplo, un botón
  // viejo de un embudo que ya avanzó), contesta la IA al momento. Antes se quedaban sin
  // respuesta hasta el barrido de cada 2 h.
  const botonSinDueno =
    !contentConsumed &&
    !!interactiveReplyId &&
    !(await botonDeAutomatizacion(accountId, interactiveReplyId))
  // «Mensaje con extra» (caso Graciela, 13-nov-2026): ya NO pasa a la IA
  // cuando un flujo tomó el mensaje — regla de convivencia del 22-nov-2026;
  // el webhook corta arriba en cuanto el flujo es dueño.
  if (
    !contentConsumed &&
    (!interactiveReplyId || botonSinDueno) &&
    textoParaIa.trim()
  ) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contactRecord.id,
      configOwnerUserId,
      // Lets the bot show "typing…" (and mark the message read) while
      // the reply is generated.
      inboundMessageId: message.id,
      // Solo se retira si alguna automatización contestó este mensaje. Si no,
      // contesta la IA: es lo que faltaba para las fotos y las notas de voz.
      atendidaPorAutomatizacion: automatizacionesAtendieron > 0,
    })
  }

  // «Mañana pago»: etiqueta «paga-manana» → recordatorio al día siguiente dentro
  // de las 24 h (automatización de cada producto). Nunca lanza.
  if (!interactiveReplyId && inboundText.trim()) {
    await marcarPagaManana({ accountId, userId: configOwnerUserId, contactId: contactRecord.id, texto: inboundText })
    // «Pago en 3 horas» / «a las 5 pago»: recordatorio a esa hora exacta (hoy).
    await agendarRecordatorioPago({ accountId, userId: configOwnerUserId, contactId: contactRecord.id, texto: inboundText })
  }

  // Comprobantes de pago: si la clienta tiene un pago pendiente y manda una
  // imagen o documento, la IA lo lee, le contesta y deja nota + etiquetas.
  // Nunca lanza (ver @/lib/ventas/comprobante).
  if (!contentConsumed && (message.type === 'image' || message.type === 'document')) {
    await procesarComprobante({
      accountId,
      userId: configOwnerUserId,
      contactId: contactRecord.id,
      conversationId: conversation.id,
      message,
      accessToken,
    })
  }

  // message.received (API pública) ya se lanzó justo tras insertar el
  // mensaje; conversation.created, antes, al abrir el hilo.
}

async function parseMessageContent(
  message: WhatsAppMessage,
  accessToken: string,
  // Tenancy + opt-out for the media mirror. Null disables mirroring
  // entirely, which is what the account-level toggle does.
  mirror: { accountId: string } | null,
  // Cómo transcribir una nota de voz. Se inyecta desde el llamador para que
  // este parser no tenga que saber nada de la configuración de la cuenta.
  transcribir?: (url: string | null, mimeType: string | null) => Promise<string | null>
): Promise<{
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  /**
   * For interactive button / list replies: the stable id of the tapped
   * option (whatever we put on the button when sending). Used by the
   * Flows engine to advance the per-contact run; persisted to
   * `messages.interactive_reply_id` so the inbox bubble can render the
   * tap with the right affordance. Null for everything else.
   */
  interactiveReplyId: string | null
  /**
   * Respuesta a una solicitud oficial de permiso de llamada. Se maneja
   * aparte de `interactiveReplyId` porque no es un botón de menú.
   */
  callPermission: {
    response: 'accept' | 'reject'
    is_permanent: boolean
    expiration_timestamp?: number | null
    context_id?: string | null
  } | null
}> {
  // getMediaUrl signature is (mediaId, accessToken) — earlier code had
  // the args swapped, so every verification hit an invalid Meta URL and
  // fell through to the catch block, leaving mediaUrl as null. That's
  // why images showed up as empty bubbles in the inbox.
  //
  // Beyond verifying, this is where inbound media gets COPIED into the
  // `chat-media` bucket (issue #466). Meta deletes media ~30 days after
  // receipt, so the `/api/whatsapp/media/<id>` proxy URL we used to
  // store is a pointer with an expiry date on it — every inbound
  // attachment silently became "Photo unavailable" a month later.
  // Mirroring stores a durable public URL instead.
  //
  // The mirror is strictly best-effort. `mirrorInboundMedia` swallows
  // its own failures and returns null, and we fall back to the proxy
  // URL — a webhook that throws would have Meta retry the delivery and
  // re-run everything downstream, which is a far worse outcome than an
  // attachment that expires.
  const verifyAndBuildUrl = async (
    mediaId: string,
    fileName?: string | null
  ): Promise<string | null> => {
    try {
      const info = await getMediaUrl({ mediaId, accessToken })

      if (mirror) {
        const mirrored = await mirrorInboundMedia({
          storage: supabaseAdmin().storage,
          accountId: mirror.accountId,
          mediaId,
          downloadUrl: info.url,
          accessToken,
          mimeType: info.mimeType,
          fileSize: info.fileSize,
          fileName,
          messageTimestamp: message.timestamp,
        })
        if (mirrored) return mirrored
      }

      return `/api/whatsapp/media/${mediaId}`
    } catch (error) {
      console.error(
        `Failed to verify media ${mediaId} with Meta:`,
        error instanceof Error ? error.message : error
      )
      return null
    }
  }

  // Default shape — each case overrides only the fields it cares about.
  // Keeps the new `interactiveReplyId` field DRY across every return site.
  const empty = {
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    interactiveReplyId: null,
    callPermission: null,
  }

  switch (message.type) {
    case 'text':
      return { ...empty, contentText: message.text?.body || null }

    case 'image':
      if (message.image?.id) {
        return {
          ...empty,
          contentText: message.image.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.image.id),
          mediaType: message.image.mime_type,
        }
      }
      return empty

    case 'video':
      if (message.video?.id) {
        return {
          ...empty,
          contentText: message.video.caption || null,
          mediaUrl: await verifyAndBuildUrl(message.video.id),
          mediaType: message.video.mime_type,
        }
      }
      return empty

    case 'document':
      if (message.document?.id) {
        return {
          ...empty,
          contentText:
            message.document.caption || message.document.filename || null,
          // The sender's own filename becomes the mirrored object's
          // name, so saving the attachment yields `invoice.pdf` even
          // when a caption displaced the filename in content_text.
          mediaUrl: await verifyAndBuildUrl(
            message.document.id,
            message.document.filename
          ),
          mediaType: message.document.mime_type,
        }
      }
      return empty

    case 'audio':
      if (message.audio?.id) {
        const audioUrl = await verifyAndBuildUrl(message.audio.id)
        return {
          ...empty,
        // La nota de voz se transcribe para que el agente IA la lea y conteste.
        contentText: transcribir
          ? await transcribir(audioUrl, message.audio.mime_type ?? null)
          : await transcribirNotaDeVozDeCuenta({
              db: supabaseAdmin(),
              accountId: mirror?.accountId ?? '',
              mediaUrl: audioUrl,
              accessToken,
              mimeType: message.audio.mime_type,
            }),
          mediaUrl: audioUrl,
          mediaType: message.audio.mime_type,
        }
      }
      return empty

    case 'sticker':
      // Stickers are images under the hood. Treat them as such so the
      // MessageBubble renders the <img>. The caller maps the DB
      // content_type to 'image' for the CHECK constraint.
      if (message.sticker?.id) {
        return {
          ...empty,
          mediaUrl: await verifyAndBuildUrl(message.sticker.id),
          mediaType: message.sticker.mime_type,
        }
      }
      return empty

    case 'location':
      if (message.location) {
        const loc = message.location
        const locationText = [loc.name, loc.address, `${loc.latitude},${loc.longitude}`]
          .filter(Boolean)
          .join(' - ')
        return { ...empty, contentText: locationText }
      }
      return empty

    case 'reaction':
      return { ...empty, contentText: message.reaction?.emoji || null }

    case 'interactive': {
      // The customer tapped a reply button or a list row on a message
      // we previously sent. Meta delivers `interactive.button_reply` for
      // 3-button messages and `interactive.list_reply` for list messages.
      // Use the human-readable title as contentText so the inbox bubble
      // renders the tap legibly ("Existing customer"), and stash the
      // stable id separately so the Flows engine can route on it.
      const permiso = message.interactive?.call_permission_reply
      if (permiso?.response) {
        return {
          ...empty,
          contentText:
            permiso.response === 'accept'
              ? '[Permiso de llamada: aceptado]'
              : '[Permiso de llamada: rechazado]',
          callPermission: {
            response: permiso.response,
            is_permanent: permiso.is_permanent === true,
            expiration_timestamp: permiso.expiration_timestamp ?? null,
            context_id: message.context?.id ?? null,
          },
        }
      }
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      if (reply?.id) {
        return {
          ...empty,
          contentText: reply.title || reply.id,
          interactiveReplyId: reply.id,
        }
      }
      return { ...empty, contentText: '[Interactive reply]' }
    }

    case 'button': {
      // Quick-reply tap on a TEMPLATE message. Meta delivers these under
      // their own `button` envelope rather than `interactive` above, so
      // without this case they fell through to `default` and landed in
      // the inbox as "[Unsupported message type: button]" with a null
      // interactiveReplyId — which also meant the Flows engine and the
      // `interactive_reply` automation trigger never saw the tap, so
      // nothing chained off a broadcast reply (issue #478).
      //
      // `payload` is the stable value (the analogue of
      // `button_reply.id`); `text` is the visible label. Prefer the
      // payload for routing and the label for display, each falling
      // back to the other since a template may carry only one.
      const payload = message.button?.payload || null
      const label = message.button?.text || null
      return {
        ...empty,
        contentText: label || payload,
        interactiveReplyId: payload || label,
      }
    }

    default:
      return {
        ...empty,
        contentText: `[Unsupported message type: ${message.type}]`,
      }
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ContactRow = any

interface ContactOutcome {
  contact: ContactRow
  /** True when this call created the row; drives new_contact_created
   *  automation dispatch in processMessage. */
  wasCreated: boolean
}

/**
 * Look a contact up by BSUID. Exact match on the column backing
 * migration 040's unique index — no fuzzy matching, because a BSUID is
 * an opaque identifier with exactly one correct spelling.
 */
async function findContactByWaUserId(
  accountId: string,
  waUserId: string
): Promise<ContactRow | null> {
  const { data, error } = await supabaseAdmin()
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq('wa_user_id', waUserId)
    .maybeSingle()

  if (error) {
    console.error('[webhook] BSUID contact lookup failed:', error.message)
    return null
  }
  return data ?? null
}

/**
 * Fields worth writing back onto a contact we just matched, given what
 * this delivery told us. Returns null when nothing changed, so the
 * common case costs no UPDATE.
 *
 * The BSUID backfill is the important one: it stamps the id onto a
 * contact we have only ever known by phone, so the NEXT message from
 * that person — which may well arrive with no phone number at all —
 * still resolves to this same row instead of forking a new one.
 * Likewise a phone backfill upgrades a BSUID-only contact the moment
 * Meta discloses the number, making them reachable by every existing
 * phone-based code path.
 */
function contactIdentityPatch(
  existing: ContactRow,
  identity: WaIdentity
): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {}

  // Only ever from a label Meta actually supplied. `identityDisplayName`
  // falls back to the phone number / BSUID, which is the right choice
  // for a brand-new row but would clobber an agent's hand-edited name
  // on every inbound message from a contact with no WhatsApp profile
  // name.
  const name = identity.name || identity.waUsername
  if (name && name !== existing.name) patch.name = name

  if (identity.waUserId && identity.waUserId !== existing.wa_user_id) {
    patch.wa_user_id = identity.waUserId
  }
  if (
    identity.waParentUserId &&
    identity.waParentUserId !== existing.wa_parent_user_id
  ) {
    patch.wa_parent_user_id = identity.waParentUserId
  }
  if (identity.waUsername && identity.waUsername !== existing.wa_username) {
    patch.wa_username = identity.waUsername
  }
  // Only ever fills a blank. An existing number is left alone — the
  // send path's variant retry already owns correcting it, and Meta's
  // formatting differences are not a reason to rewrite it.
  if (identity.phone && !normalizePhone(existing.phone ?? '')) {
    patch.phone = identity.phone
  }

  return Object.keys(patch).length > 0 ? patch : null
}

async function findOrCreateContact(
  accountId: string,
  configOwnerUserId: string,
  identity: WaIdentity
): Promise<ContactOutcome | null> {
  // BSUID first when we have one. It's stable per (user, business
  // portfolio) and, unlike the phone number, Meta will keep sending it
  // — so it's the key that survives a customer adopting a username.
  let existingContact: ContactRow | null = identity.waUserId
    ? await findContactByWaUserId(accountId, identity.waUserId)
    : null

  // Fall back to the phone. The same helper backs the manual contact form
  // and CSV import, so all three paths agree on what "same number"
  // means (issue #212).
  if (!existingContact && identity.phone) {
    existingContact = await findExistingContact(
      supabaseAdmin(),
      accountId,
      identity.phone,
    )
  }

  if (existingContact) {
    // Archivado por un número baneado y vuelve a escribir a un número
    // vivo: reaparece en el dashboard (migración 101).
    if ((existingContact as { archived_at?: string | null }).archived_at) {
      const { error: errDesarchivar } = await supabaseAdmin()
        .from('contacts')
        .update({ archived_at: null })
        .eq('id', existingContact.id)
      if (errDesarchivar) console.error('[webhook] no se pudo desarchivar el contacto:', errDesarchivar.message)
    }
    const patch = contactIdentityPatch(existingContact, identity)
    if (patch) {
      const { data: updated, error: updateError } = await supabaseAdmin()
        .from('contacts')
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq('id', existingContact.id)
        .select()
        .maybeSingle()

      if (updateError) {
        // A BSUID backfill can lose a race with a concurrent delivery
        // that already claimed it for another row. Not fatal — the
        // message still belongs to the contact we matched.
        console.error(
          '[webhook] contact identity backfill failed:',
          updateError.message
        )
      } else if (updated) {
        existingContact = updated
      }
    }
    return { contact: existingContact, wasCreated: false }
  }

  // Create new contact. account_id is the tenancy column;
  // user_id is the NOT NULL FK audit column (no inbound message
  // has a single "user who created" it — we attribute to the
  // WhatsApp config owner as a stable default).
  //
  // `phone` stays NOT NULL in the schema, so a BSUID-only sender is
  // stored with '' — which migration 022's partial unique index
  // tolerates, and migration 040's BSUID index is what keeps them
  // unique instead.
  const { data: newContact, error: createError } = await supabaseAdmin()
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      phone: identity.phone,
      name: identityDisplayName(identity),
      wa_user_id: identity.waUserId,
      wa_parent_user_id: identity.waParentUserId,
      wa_username: identity.waUsername,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery (or another path)
    // created this contact between our lookup and insert, and a unique
    // index (022's phone, or 040's BSUID) rejected the duplicate.
    // Re-resolve the existing row instead of dropping the message.
    if (isUniqueViolation(createError)) {
      const raced = identity.waUserId
        ? await findContactByWaUserId(accountId, identity.waUserId)
        : null
      if (raced) return { contact: raced, wasCreated: false }
      if (identity.phone) {
        const racedByPhone = await findExistingContact(
          supabaseAdmin(),
          accountId,
          identity.phone
        )
        if (racedByPhone) return { contact: racedByPhone, wasCreated: false }
      }
    }
    console.error('Error creating contact:', createError)
    return null
  }

  return { contact: newContact, wasCreated: true }
}

async function findOrCreateConversation(
  accountId: string,
  configOwnerUserId: string,
  contactId: string,
  connectionId: string | null,
) {
  // Un hilo por contacto y conexión (migración 089). Las filas legacy
  // sin conexión siguen resolviéndose por (account, contact, null).
  const porContacto = () => {
    const q = supabaseAdmin()
      .from('conversations')
      .select('*')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
    return connectionId
      ? q.eq('connection_id', connectionId)
      : q.is('connection_id', null)
  }

  const { data: existingRows, error: findError } = await porContacto()
    .order('created_at', { ascending: true })
    .limit(1)

  if (findError) {
    console.error('Error finding conversation:', findError)
    return null
  }

  if (existingRows && existingRows.length > 0) {
    return { conversation: existingRows[0], created: false }
  }

  // Create new conversation. Same tenancy + audit split as
  // findOrCreateContact above.
  const { data: newConv, error: createError } = await supabaseAdmin()
    .from('conversations')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      contact_id: contactId,
      connection_id: connectionId,
    })
    .select()
    .single()

  if (createError) {
    // Lost a race: a concurrent inbound delivery created the
    // conversation between our lookup and insert. Re-resolve the
    // winning row instead of dropping the message.
    if (isUniqueViolation(createError)) {
      const { data: raced } = await porContacto()
        .order('created_at', { ascending: true })
        .limit(1)
      if (raced && raced.length > 0) {
        return { conversation: raced[0], created: false }
      }
    }
    console.error('Error creating conversation:', createError)
    return null
  }

  return { conversation: newConv, created: true }
}

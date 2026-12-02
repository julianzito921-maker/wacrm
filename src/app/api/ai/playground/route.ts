import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { latestUserMessage } from '@/lib/ai/query'
import { AiError, type ChatMessage } from '@/lib/ai/types'
import { getT } from '@/lib/i18n/translate'
import { normalizarAgente } from '@/lib/agentes/tipos'
import { promptDelAgente } from '@/lib/agentes/prompt'
import { separarMarcasAgente } from '@/lib/agentes/marcas'
import { modeloDelMotor } from '@/lib/agentes/motor'

const t = getT('Api')

// Keep the tested transcript bounded, mirroring the live context window.
const MAX_TURNS = 20

/**
 * POST /api/ai/playground  (agent+)
 *
 * Test-chat with the account's agent WITHOUT touching WhatsApp. Runs the
 * exact same path the auto-reply bot uses — knowledge-base retrieval +
 * `auto_reply` system prompt + the configured provider — so what you see
 * here is what a real customer would get. Reads the config even when the
 * master switch is off (requireActive:false) so you can try it before
 * going live. Stateless: the client sends the running transcript each turn.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')

    const limit = checkRateLimit(`ai-playground:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const rawMessages = Array.isArray(body?.messages) ? body.messages : null
    if (!rawMessages) {
      return NextResponse.json({ error: t('ai.messagesRequired') }, { status: 400 })
    }

    const messages: ChatMessage[] = rawMessages
      .filter(
        (m: unknown): m is ChatMessage =>
          !!m &&
          typeof m === 'object' &&
          ((m as ChatMessage).role === 'user' ||
            (m as ChatMessage).role === 'assistant') &&
          typeof (m as ChatMessage).content === 'string' &&
          (m as ChatMessage).content.trim().length > 0,
      )
      .slice(-MAX_TURNS)

    if (messages.length === 0) {
      return NextResponse.json(
        { error: t('ai.sendMessageToTest') },
        { status: 400 },
      )
    }

    const config = await loadAiConfig(supabase, accountId, {
      requireActive: false,
    }).catch((err) => {
      console.error('[ai/playground] loadAiConfig error:', err)
      throw new AiError(t('ai.storedKeyUndecryptable'), {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: t('ai.noAgentConfigured'),
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    // «Prueba en vivo» del editor de agentes: mismo prompt y motor que
    // usará el agente con clientes reales. Las marcas [[…]] se quitan y
    // se devuelven aparte para ver qué habilidad o dato disparó.
    const agenteId = typeof body?.agent_id === 'string' ? body.agent_id : ''
    let agente: ReturnType<typeof normalizarAgente> | null = null
    if (agenteId) {
      const { data: fila } = await supabase
        .from('ai_agents')
        .select('*')
        .eq('id', agenteId)
        .eq('account_id', accountId)
        .maybeSingle()
      if (!fila) return NextResponse.json({ error: 'not_found' }, { status: 404 })
      agente = normalizarAgente(fila as Record<string, unknown>)
    }
    const configUsada = agente
      ? { ...config, model: modeloDelMotor(agente.configuracion.motor, config.model) }
      : config

    const knowledge = await retrieveKnowledge(
      supabase,
      accountId,
      configUsada,
      latestUserMessage(messages),
    )
    const systemPrompt = buildSystemPrompt({
      userPrompt: agente
        ? promptDelAgente(agente, {
            firmarAhora: agente.configuracion.firmar && !messages.some((m) => m.role === 'assistant'),
          })
        : config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
    })

    const { text, handoff } = await generateReply({ config: configUsada, systemPrompt, messages })
    if (!agente) return NextResponse.json({ reply: text, handoff })
    const marcas = separarMarcasAgente(text ?? '')
    const habilidades = agente.habilidades
      .filter((h) => marcas.habilidades.includes(h.id))
      .map((h) => ({ id: h.id, situacion: h.situacion, accion: h.accion, respuesta: h.respuesta, fecha: marcas.fechas[h.id] ?? null }))
    const reply = habilidades.some((h) => h.respuesta === 'none') ? '' : marcas.texto
    return NextResponse.json({ reply, handoff, habilidades, datos: marcas.datos })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}

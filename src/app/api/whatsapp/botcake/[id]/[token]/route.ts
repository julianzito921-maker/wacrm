import crypto from 'node:crypto';
import { NextResponse } from 'next/server';

import { supabaseAdmin } from '@/lib/flows/admin-client';
import { decrypt } from '@/lib/whatsapp/encryption';
import { readCappedBody } from '@/lib/whatsapp/webhook-body';
import { aWebhookMeta, esBotcake, leerEvento, RESPUESTA_VACIA } from '@/lib/whatsapp/botcake';
import { POST as webhookMeta } from '../../../webhook/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function iguales(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Entrada del puente Botcake: el bloque JSON API de Botcake hace POST aquí
 * con cada mensaje de la clienta. Botcake no firma: la URL lleva un
 * secreto por conexión. El mensaje se traduce al formato de Meta, se firma
 * con el secreto propio de la conexión y entra por el MISMO webhook de
 * Meta, así flujos, IA, inbox y ventas no distinguen el proveedor.
 *
 * Siempre contesta un bloque dinámico vacío: Botcake no envía nada; las
 * respuestas salen del CRM por la API de Botcake.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string; token: string }> },
) {
  const { id, token } = await context.params;
  const db = supabaseAdmin();
  const { data: conexion } = await db
    .from('whatsapp_connections')
    .select('id, phone_number_id, verify_token, app_secret')
    .eq('id', id)
    .maybeSingle();
  if (!conexion || !esBotcake(conexion.phone_number_id as string) || !conexion.verify_token) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  let secretoUrl: string;
  let secretoFirma: string;
  try {
    secretoUrl = decrypt(conexion.verify_token as string);
    secretoFirma = decrypt(conexion.app_secret as string);
  } catch {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }
  if (!iguales(token, secretoUrl)) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const raw = await readCappedBody(request);
  if (raw === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
  const evento = leerEvento(raw);
  if (!evento) {
    console.warn('[botcake] aviso sin psid:', raw.slice(0, 300));
    return NextResponse.json(RESPUESTA_VACIA);
  }

  const phoneNumberId = conexion.phone_number_id as string;
  const cuerpo = aWebhookMeta(evento, phoneNumberId);
  if (!cuerpo) return NextResponse.json(RESPUESTA_VACIA);

  const json = JSON.stringify(cuerpo);
  const firma = 'sha256=' + crypto.createHmac('sha256', secretoFirma).update(json).digest('hex');
  const res = await webhookMeta(
    new Request(request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': firma },
      body: json,
    }),
  );
  if (!res.ok) console.error('[botcake] el webhook interno respondió', res.status);
  return NextResponse.json(RESPUESTA_VACIA);
}

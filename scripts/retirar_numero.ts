// Retira del CRM uno o varios números baneados, POR CONEXIÓN
// (whatsapp_connections.id): ficha en messaging_alerts, corta corridas,
// esperas y cola de sus chats, ARCHIVA (no borra) sus conversaciones y
// los contactos que solo hablaron con él, apaga sus flujos (y los de la
// cuenta si ya no queda otro número vivo), borra sus plantillas, apaga
// el puente de Botcake y deja la conexión inactiva. Meta va a mano.
// Uso: railway run --service wacrm npx tsx --tsconfig tsconfig.json scripts/retirar_numero.ts <connection_id> "<motivo>" [<connection_id> "<motivo>" ...]
import { retirarConexion } from '../src/lib/messaging/retiro'
;(async () => {
  const a = process.argv.slice(2)
  for (let i = 0; i < a.length; i += 2) {
    console.log(JSON.stringify(await retirarConexion(a[i], a[i + 1] ?? 'retiro manual'), null, 1))
  }
})()

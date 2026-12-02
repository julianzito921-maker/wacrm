# Alta de una isla de WhatsApp

Una isla = 1 portafolio + 1 app + 1 usuario del sistema + 1 token + 1 WABA + su número.
Si Meta tumba una isla, las demás siguen vendiendo. Todas usan el mismo webhook de Railway.

## A. En Meta (lo hace Julián a mano, con calma, sin ráfagas)
1. **Portafolio** con datos reales y web con /privacidad, /terminos, /reembolsos.
2. **WABA y número:** Configuración → Cuentas → Cuentas de WhatsApp → Agregar. Número nuevo, nombre visible = marca de la isla. Copia el **WABA ID real** (no la «Messaging account»).
3. **App** en developers.facebook.com, dentro de ESE portafolio. Caso de uso «Conectarte con los clientes a través de WhatsApp». Llena Configuración → Básica y publícala (Live). Copia el **App ID** y el **App Secret**.
4. **Usuario del sistema** del portafolio (Admin): asígnale la app y la WABA con control total. Genera un **token que no caduque** con `whatsapp_business_messaging` y `whatsapp_business_management`.
5. **PIN** de verificación en dos pasos del número (6 dígitos).

## B. En el CRM (automático)
6. Copia `islas/ejemplo.json` a `islas/<nombre>.json` y llénalo. La carpeta `islas/` no se sube a git.
7. Revisa (solo lectura):
   `railway run --service wacrm npx tsx --tsconfig tsconfig.json scripts/alta_isla.ts islas/<nombre>.json`
8. Con todo en ✅ o ⏳, conecta (registra el número, suscribe la WABA y guarda la conexión cifrada):
   `... scripts/alta_isla.ts islas/<nombre>.json --conectar`

## C. Webhook de la app (Julián, en developers.facebook.com)
9. WhatsApp → Configuración → Webhook. URL: `https://wacrm-production-e3cd4a64.up.railway.app/api/whatsapp/webhook`. Token de verificación: el `verify_token` del archivo (va después del paso 8, porque el CRM ya lo conoce). Suscribe el campo **messages**.
10. Vuelve a correr el paso 7: todo debe salir ✅. Manda un «Hola» de prueba al número.

## D. Checkpoint antes de `--conectar` (todo en ✅ o no se conecta)
- API oficial (Cloud API o D-API `cloud-…`); nunca QR para números con tráfico.
- Número totalmente nuevo, nunca usado ni ligado a nada baneado.
- Todo del país de la verificación del negocio: cuenta publicitaria, WABA y facturación en MXN, tarjeta mexicana, zona America/Mexico_City, número mexicano, altas desde IP de México.
- Nombre legal ↔ marca ↔ página ↔ nombre visible de WhatsApp ↔ web ↔ anuncio coinciden.
- Anuncio, mensaje predeterminado, perfil, página y primera respuesta sin palabras sensibles del nicho.

## E. Calentamiento de 7 días
- Días 1–7: el embudo de venta NO se conecta a esta conexión. Claude atiende desde el CRM con automatizaciones dentro de las 24 h, mensajes cortos y naturales, solo a personas reales que escriben (nada de conversaciones inventadas). Volumen bajo y creciente; salud revisada a diario.
- Día 8: si la calidad sigue GREEN y no hay avisos, se conecta el flujo y se sube el tráfico por escalones.

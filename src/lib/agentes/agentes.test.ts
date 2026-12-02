import { describe, expect, it } from "vitest";
import { normalizarAgente, CAMPOS_INICIALES } from "./tipos";
import { promptDelAgente, promptDeInstrucciones } from "./prompt";
import { dentroDeVentana, separarMarcasAgente } from "./marcas";
import { seguimientoQueToca } from "./seguimiento";
import { habilidadesPedidas, humanoAsumio, modeloDelMotor, ordenDeRespuesta } from "./motor";

const base = () =>
  normalizarAgente({
    id: "a1",
    account_id: "c1",
    name: "Leo",
    instrucciones: {
      que_hace: "resuelve la duda del anuncio y manda al flujo",
      objetivo: "sell",
      cliente: "mujer de 25 a 40",
      estilo: "consultivo",
      ejemplos: ["Hola, qué gusto 🙌", "", ""],
      reglas: "Sin descuentos fuera de la oferta.",
      nunca_hablar: "política",
      emojis: true,
    },
    habilidades: [
      { id: "pagar", situacion: "el cliente pidió pagar", accion: "trigger_flow", flujo_id: "f1", respuesta: "after" },
      { id: "humano", situacion: "pide hablar con una persona", accion: "transfer_human", respuesta: "none" },
      { id: "apagada", situacion: "algo", accion: "apply_label", etiqueta: "x", activa: false },
    ],
    seguimientos: [
      { id: "s1", esperar: 2, unidad: "hours", dias: [], desde: "00:00", hasta: "23:59", modo: "agente" },
      { id: "s2", esperar: 30, unidad: "minutes", dias: [], desde: "00:00", hasta: "23:59", modo: "flujo", flujo_id: "f2" },
    ],
  });

describe("agente: valores y normalización", () => {
  it("un agente nuevo trae los campos de Leona y la configuración por defecto", () => {
    const a = normalizarAgente({ name: "Nina" });
    expect(a.campos.map((c) => c.campo)).toEqual(CAMPOS_INICIALES.map((c) => c.campo));
    expect(a.configuracion).toMatchObject({ buffer_segundos: 5, partir: true, motor: "equilibrado", parar_con_humano: true });
    expect(a.instrucciones.objetivo).toBe("sell");
  });

  it("limpia lo que no es válido: máx. 5 follow-ups, archivos solo https, valores fuera de lista", () => {
    const a = normalizarAgente({
      seguimientos: Array.from({ length: 8 }, (_, i) => ({ id: `s${i}` })),
      archivos: [{ nombre: "Tabla de precios", url: "https://x.test/p.pdf" }, { nombre: "malo", url: "http://x.test" }],
      configuracion: { buffer_segundos: 7, motor: "turbo" },
      instrucciones: { objetivo: "otro", estilo: "x" },
    });
    expect(a.seguimientos).toHaveLength(5);
    expect(a.archivos).toEqual([{ clave: "tabla_de_precios", nombre: "Tabla de precios", url: "https://x.test/p.pdf", tipo: "document" }]);
    expect(a.configuracion.buffer_segundos).toBe(5);
    expect(a.configuracion.motor).toBe("equilibrado");
    expect(a.instrucciones.estilo).toBe("vendedor");
  });
});

describe("agente: prompt", () => {
  it("se arma con Instrucciones cuando el campo Prompt está vacío", () => {
    const p = promptDeInstrucciones(base());
    expect(p).toContain("Eres Leo");
    expect(p).toContain("VENDER");
    expect(p).toContain("Consultivo");
    expect(p).toContain("«Hola, qué gusto 🙌»");
    expect(p).toContain("Nunca hables de: política.");
  });

  it("el Prompt escrito a mano manda sobre lo de arriba", () => {
    const a = base();
    a.instrucciones.prompt = "Prompt propio";
    expect(promptDeInstrucciones(a)).toBe("Prompt propio");
  });

  it("lista solo habilidades activas con su marca, los datos y los archivos", () => {
    const a = base();
    a.archivos = [{ clave: "precios", nombre: "Tabla de precios", url: "https://x.test/p.pdf", tipo: "document" }];
    const p = promptDelAgente(a, { firmarAhora: true });
    expect(p).toContain("[[HABILIDAD:pagar]]");
    expect(p).toContain("[[HABILIDAD:humano]] (no escribas nada más que la marca)");
    expect(p).not.toContain("[[HABILIDAD:apagada]]");
    expect(p).toContain("[[DATO:campo=valor]]");
    expect(p).toContain("[[ARCHIVO:precios]]");
    expect(p).toContain("— Leo");
  });
});

describe("agente: marcas y reglas del motor", () => {
  it("separa habilidades y datos del texto", () => {
    const r = separarMarcasAgente("Claro, te paso el pago 🙌\n[[HABILIDAD:pagar]]\n[[DATO:ciudad=Puebla]]");
    expect(r).toEqual({ texto: "Claro, te paso el pago 🙌", habilidades: ["pagar"], datos: [{ campo: "ciudad", valor: "Puebla" }], fechas: {} });
  });

  it("orden de respuesta: no responde > después > antes", () => {
    const a = base();
    expect(ordenDeRespuesta(habilidadesPedidas(a, ["pagar"]))).toBe("after");
    expect(ordenDeRespuesta(habilidadesPedidas(a, ["pagar", "humano"]))).toBe("none");
    expect(habilidadesPedidas(a, ["apagada"])).toEqual([]);
  });

  it("un humano asumió si el último saliente lo escribió una persona", () => {
    expect(humanoAsumio([{ sender_type: "customer" }, { sender_type: "agent", ai_generated: false }])).toBe(true);
    expect(humanoAsumio([{ sender_type: "agent" }, { sender_type: "bot", ai_generated: true }])).toBe(false);
    expect(humanoAsumio([{ sender_type: "customer" }])).toBe(false);
  });

  it("motor → modelo: sin variables usa el de la cuenta", () => {
    expect(modeloDelMotor("equilibrado", "deepseek-chat")).toBe("deepseek-chat");
    expect(modeloDelMotor("economico", "deepseek-chat")).toBe(process.env.AI_MODELO_ECONOMICO || "deepseek-chat");
  });

  it("ventana de días y horas en hora de México", () => {
    // Lunes 1-dic-2026 15:00 CDMX = 21:00 UTC
    const lunes15 = new Date("2026-12-01T21:00:00Z");
    expect(dentroDeVentana(lunes15, { dias: [], desde: "09:00", hasta: "18:00" })).toBe(true);
    expect(dentroDeVentana(lunes15, { dias: [0, 6], desde: "09:00", hasta: "18:00" })).toBe(false);
    expect(dentroDeVentana(lunes15, { dias: [], desde: "16:00", hasta: "18:00" })).toBe(false);
  });
});

describe("agente: follow-up", () => {
  const a = base();
  const ahora = new Date("2026-12-01T21:00:00Z");
  const hace = (min: number) => new Date(ahora.getTime() - min * 60_000).toISOString();

  it("toca el primero cuando el lead calla más que la espera", () => {
    const r = seguimientoQueToca(
      { id: "c", last_inbound_at: hace(200), last_reply_at: hace(150), agente_seguimiento: 0, agente_seguimiento_at: null },
      a.seguimientos,
      ahora,
    );
    expect(r?.indice).toBe(0);
  });

  it("no toca si aún no pasa la espera, si el lead fue el último o fuera de 24 h", () => {
    expect(
      seguimientoQueToca({ id: "c", last_inbound_at: hace(100), last_reply_at: hace(60), agente_seguimiento: 0, agente_seguimiento_at: null }, a.seguimientos, ahora),
    ).toBeNull();
    expect(
      seguimientoQueToca({ id: "c", last_inbound_at: hace(10), last_reply_at: hace(300), agente_seguimiento: 0, agente_seguimiento_at: null }, a.seguimientos, ahora),
    ).toBeNull();
    expect(
      seguimientoQueToca({ id: "c", last_inbound_at: hace(25 * 60), last_reply_at: hace(24 * 60), agente_seguimiento: 0, agente_seguimiento_at: null }, a.seguimientos, ahora),
    ).toBeNull();
  });

  it("el segundo cuenta desde el primero; si el lead escribió, vuelve a 0", () => {
    const tras = seguimientoQueToca(
      { id: "c", last_inbound_at: hace(300), last_reply_at: hace(250), agente_seguimiento: 1, agente_seguimiento_at: hace(40) },
      a.seguimientos,
      ahora,
    );
    expect(tras?.indice).toBe(1);
    const reinicia = seguimientoQueToca(
      { id: "c", last_inbound_at: hace(200), last_reply_at: hace(150), agente_seguimiento: 2, agente_seguimiento_at: hace(300) },
      a.seguimientos,
      ahora,
    );
    expect(reinicia?.indice).toBe(0);
  });

  it("después del último follow-up no manda más", () => {
    expect(
      seguimientoQueToca({ id: "c", last_inbound_at: hace(600), last_reply_at: hace(500), agente_seguimiento: 2, agente_seguimiento_at: hace(100) }, a.seguimientos, ahora),
    ).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { MODELOS, modeloPorId } from "./modelos";
import { normalizarAgente } from "./tipos";
import { instanteMexico, separarMarcasAgente } from "./marcas";
import { separarProgramadas } from "./motor";
import { promptDelAgente } from "./prompt";
import { textoDeHtml, textosDeNodos } from "./crear-con-ia";

describe("modelos listos", () => {
  it("Leo, Nina y Teo se normalizan completos y con habilidades válidas", () => {
    expect(MODELOS.map((m) => m.titulo)).toEqual(["Leo · Ventas", "Nina · Soporte", "Teo · Recuperación"]);
    for (const m of MODELOS) {
      const a = normalizarAgente(m.agente as unknown as Record<string, unknown>);
      expect(a.name).toBe(m.agente.name);
      expect(a.instrucciones.ejemplos.filter(Boolean)).toHaveLength(3);
      expect(a.habilidades.length).toBeGreaterThan(0);
      expect(a.habilidades.every((h) => h.situacion.length > 10)).toBe(true);
    }
    expect(modeloPorId("teo")?.agente.name).toBe("Teo");
    expect(modeloPorId("x")).toBeNull();
  });

  it("Teo respeta la regla de promesas de pago (no insiste)", () => {
    expect(modeloPorId("teo")!.agente.instrucciones!.reglas).toMatch(/quedo atenta a la fecha indicada/);
  });
});

describe("«el día que el lead diga»", () => {
  it("la marca trae fecha y hora opcional", () => {
    const r = separarMarcasAgente("Perfecto, quedo atenta 🙌\n[[HABILIDAD:fecha@2026-12-05]]\n[[HABILIDAD:otra@2026-12-06 9:30]]");
    expect(r.habilidades).toEqual(["fecha", "otra"]);
    expect(r.fechas).toEqual({ fecha: { fecha: "2026-12-05" }, otra: { fecha: "2026-12-06", hora: "09:30" } });
    expect(r.texto).toBe("Perfecto, quedo atenta 🙌");
  });

  it("fecha de México → UTC (10:00 por defecto) y rechaza fechas que no existen", () => {
    expect(instanteMexico("2026-12-05")?.toISOString()).toBe("2026-12-05T16:00:00.000Z");
    expect(instanteMexico("2026-12-05", "21:30")?.toISOString()).toBe("2026-12-06T03:30:00.000Z");
    expect(instanteMexico("2026-02-31")).toBeNull();
    expect(instanteMexico("mañana")).toBeNull();
  });

  it("solo se programan las on_date con fecha futura; lo demás va ya", () => {
    const a = normalizarAgente({
      habilidades: [
        { id: "fecha", situacion: "dice qué día paga", accion: "apply_label", etiqueta: "paga", cuando: "on_date" },
        { id: "ya", situacion: "pide pagar", accion: "trigger_flow", cuando: "now" },
      ],
    });
    const ahora = new Date("2026-12-01T20:00:00Z");
    const r = separarProgramadas(a.habilidades, { fecha: { fecha: "2026-12-05" }, ya: { fecha: "2026-12-05" } }, ahora);
    expect(r.programadas.map((p) => p.habilidad.id)).toEqual(["fecha"]);
    expect(r.ahora.map((h) => h.id)).toEqual(["ya"]);
    const vencida = separarProgramadas(a.habilidades, { fecha: { fecha: "2026-11-20" } }, ahora);
    expect(vencida.programadas).toEqual([]);
  });

  it("el prompt dice la fecha de hoy y cómo marcar la fecha", () => {
    const a = normalizarAgente({
      habilidades: [{ id: "fecha", situacion: "dice qué día paga", accion: "apply_label", etiqueta: "paga", cuando: "on_date" }],
    });
    const p = promptDelAgente(a);
    expect(p).toContain("[[HABILIDAD:fecha@AAAA-MM-DD]]");
    expect(p).toMatch(/Hoy es \d{4}-\d{2}-\d{2}/);
  });
});

describe("crear con IA: material", () => {
  it("saca los textos que ve el cliente en el flujo, sin claves ni enlaces", () => {
    const t = textosDeNodos([
      { node_type: "send_message", config: { text: "Hola, te cuento de las cápsulas de café 🌸", next_node_key: "n2" } },
      { node_type: "send_message", config: { items: [{ text: "Incluye 12 recetas paso a paso" }, { text: "https://x.test/a.png" }] } },
      { node_type: "save_reply", config: { prompt_text: "¿Lo quieres para ti o para regalar?", var_key: "respuesta_larga_x" } },
    ]);
    expect(t).toEqual([
      "Hola, te cuento de las cápsulas de café 🌸",
      "Incluye 12 recetas paso a paso",
      "¿Lo quieres para ti o para regalar?",
    ]);
  });

  it("limpia el HTML del sitio", () => {
    expect(textoDeHtml("<html><style>a{}</style><script>x()</script><h1>Cápsulas</h1><p>Precio: $99&nbsp;MXN</p></html>")).toBe(
      "Cápsulas\nPrecio: $99 MXN",
    );
  });
});

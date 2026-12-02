import { describe, expect, it } from "vitest";
import {
  aplicarConexionAiBlock,
  clabeCoincide,
  condicionElegida,
  nombreCoincide,
  promptSistemaBloqueIa,
  salidaComprobante,
  salidasBloqueIa,
} from "./bloques-avanzados";
import { configIaPropiaDelBloque } from "./engine";
import { arrancar, estadoInicial } from "./simulador";

const conds = [
  { id: "sim", label: "SIM", prompt: "Si acepta claramente", next_node_key: "a" },
  { id: "nao", label: "NAO", prompt: "Si se niega", next_node_key: "b" },
];

describe("bloque de IA como Leona", () => {
  it("el prompt lista las condicionales por prioridad con su texto", () => {
    const p = promptSistemaBloqueIa({ prompt: "Eres Ana.", conditions: conds, fallback_next: "x" });
    expect(p).toContain("Eres Ana.");
    expect(p).toContain('1. salida "sim": Si acepta claramente');
    expect(p).toContain('2. salida "nao": Si se niega');
    expect(p.indexOf("sim")).toBeLessThan(p.indexOf("nao"));
  });

  it("sin condicionales solo pide la respuesta", () => {
    const p = promptSistemaBloqueIa({ prompt: "Eres Ana.", fallback_next: "x" });
    expect(p).not.toContain("CONDICIONALES");
  });

  it("elige la condicional por id o por nombre; default = ninguna", () => {
    expect(condicionElegida(conds, "nao")?.id).toBe("nao");
    expect(condicionElegida(conds, "SIM")?.id).toBe("sim");
    expect(condicionElegida(conds, "default")).toBeNull();
    expect(condicionElegida(conds, null)).toBeNull();
  });

  it("salidas en el orden de Leona: comprobante, validaciones, condicionales, predeterminada, falla", () => {
    const s = salidasBloqueIa({
      identify_receipt: true,
      validate_clabe: true,
      validate_beneficiario: true,
      conditions: conds,
      fallback_label: "PADRAO",
    });
    expect(s.map((x) => x.id)).toEqual([
      "receipt",
      "clabe_wrong",
      "name_wrong",
      "cond:sim",
      "cond:nao",
      "fallback",
      "error",
    ]);
    expect(s.find((x) => x.id === "fallback")?.label).toBe("PADRAO");
  });

  it("conecta las salidas nuevas", () => {
    expect(aplicarConexionAiBlock({}, "error", "n9")).toEqual({ error_next: "n9" });
    expect(aplicarConexionAiBlock({}, "clabe_wrong", "n9")).toEqual({ clabe_wrong_next: "n9" });
    expect(aplicarConexionAiBlock({}, "name_wrong", "n9")).toEqual({ name_wrong_next: "n9" });
  });

  it("valida CLABE por los últimos 4 y el nombre sin importar orden ni acentos", () => {
    expect(clabeCoincide("012180015555551234", "1234")).toBe(true);
    expect(clabeCoincide("012180015555551234", "9999")).toBe(false);
    expect(nombreCoincide("Julián Pérez", "PEREZ JULIAN")).toBe(true);
    expect(nombreCoincide("Julián Pérez", "Ana López", "Julian Perez Gómez")).toBe(true);
    expect(nombreCoincide("Julián Pérez", "Ana López")).toBe(false);
  });

  it("comprobante: CLABE mal → su salida; nombre mal → su salida; si no, válido", () => {
    const cfg = {
      validate_clabe: true,
      expected_clabe: "1234",
      validate_beneficiario: true,
      expected_beneficiario: "Melani Aguilar",
      receipt_next: "ok",
      clabe_wrong_next: "clabe",
      name_wrong_next: "nombre",
    };
    expect(salidaComprobante(cfg, { ultimos_digitos_destino: "9999", beneficiario: "Melani Aguilar" })).toEqual({
      salida: "clabe_wrong",
      next: "clabe",
    });
    expect(salidaComprobante(cfg, { ultimos_digitos_destino: "1234", beneficiario: "Otra Persona" })).toEqual({
      salida: "name_wrong",
      next: "nombre",
    });
    expect(salidaComprobante(cfg, { ultimos_digitos_destino: "1234", beneficiario: "MELANI AGUILAR" })).toEqual({
      salida: "receipt",
      next: "ok",
    });
  });

  it("clave propia del bloque: lee la variable global y usa OpenRouter por defecto", () => {
    const c = configIaPropiaDelBloque(
      { credential_source: "block", api_key: "{{vars.g_openrouter}}", model: "deepseek/deepseek-chat", fallback_next: "" },
      { g_openrouter: "sk-or-123" },
    );
    expect(c).toMatchObject({
      provider: "openai_compatible",
      apiKey: "sk-or-123",
      model: "deepseek/deepseek-chat",
      baseUrl: "https://openrouter.ai/api/v1",
    });
    expect(
      configIaPropiaDelBloque({ credential_source: "block", api_key: "", model: "x", fallback_next: "" }, {}),
    ).toBeNull();
  });
});

describe("simulador: bloque de IA como Leona", () => {
  const flujo = (config: Record<string, unknown>) => ({
    id: "f1",
    trigger_type: "keyword",
    trigger_config: { keywords: ["hola"], match_type: "contains" },
    entry_node_id: "start",
    fallback_policy: { on_unknown_reply: "reprompt", max_reprompts: 1, on_exhaust: "handoff" },
    nodes: [
      { node_key: "start", node_type: "start", config: { next_node_key: "ia" } },
      { node_key: "ia", node_type: "ai_block", config: { fallback_next: "pred", ...config } },
      { node_key: "pred", node_type: "send_message", config: { text: "Predeterminada", next_node_key: "" } },
      { node_key: "falla", node_type: "send_message", config: { text: "Falló", next_node_key: "" } },
    ],
  });
  const textos = (s: Array<{ tipo?: string; texto?: string }>) =>
    s.filter((x) => typeof x.texto === "string").map((x) => x.texto);

  it("sin condicional elegida: guarda y envía la respuesta, sigue por la predeterminada", async () => {
    const r = await arrancar(estadoInicial("f1"), flujo({ auto_send: true, output_var: "mi_var" }) as never, {
      iaBloque: async () => ({ respuesta: "Hola, ¿en qué te ayudo?", salida: "default" }),
    });
    expect(textos(r.salidas as never)).toEqual(["Hola, ¿en qué te ayudo?", "Predeterminada"]);
    expect(r.estado.vars["mi_var"]).toBe("Hola, ¿en qué te ayudo?");
    expect(r.estado.vars["ai.response"]).toBe("Hola, ¿en qué te ayudo?");
  });

  it("si la IA falla, guarda el motivo y sale por «Falla»", async () => {
    const r = await arrancar(estadoInicial("f1"), flujo({ error_next: "falla" }) as never, {
      iaBloque: async () => {
        throw new Error("402 sin créditos");
      },
    });
    expect(textos(r.salidas as never)).toEqual(["Falló"]);
    expect(r.estado.vars["ai.fail.reason"]).toBeTruthy();
  });
});

describe("mensaje enviado al modelo", () => {
  it("vacío = lo que escribió el cliente (antes llegaba el texto «{{last_user_message}}» literal)", async () => {
    const { mensajeParaModelo } = await import("./bloques-avanzados");
    expect(mensajeParaModelo("", "quiero el kit", {})).toBe("quiero el kit");
    expect(mensajeParaModelo("{{last_message}} / {{vars.nombre}}", "hola", { nombre: "Ana" })).toBe("hola / Ana");
  });
});

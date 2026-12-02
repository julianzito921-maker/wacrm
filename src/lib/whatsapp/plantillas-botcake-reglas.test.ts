import { afterEach, describe, expect, it, vi } from "vitest";
import { analizarPlantilla, reglasMeta } from "./template-policy";
import { componentesParaBotcake, listarPlantillasBotcake } from "./botcake";
import { sendTemplateMessage } from "./meta-api";
import type { TemplatePayload } from "./template-validators";

const base: TemplatePayload = {
  name: "confirmacion_pedido",
  category: "Utility",
  language: "es_MX",
  body_text: "Hola {{1}}, tu pedido de la guía ya está registrado. Te avisamos cuando salga.",
};

describe("reglas de Meta en el verificador de plantillas", () => {
  it("una plantilla limpia no da avisos de reglas", () => {
    expect(reglasMeta(base)).toEqual([]);
  });

  it("variable al inicio o al final, o dos seguidas", () => {
    expect(reglasMeta({ ...base, body_text: "{{1}} tu pedido ya está registrado y listo" }).join()).toMatch(/empezar ni terminar/);
    expect(reglasMeta({ ...base, body_text: "Tu pedido ya está registrado y listo, {{1}}" }).join()).toMatch(/empezar ni terminar/);
    expect(reglasMeta({ ...base, body_text: "Hola {{1}}{{2}} tu pedido ya está registrado" }).join()).toMatch(/dos variables seguidas/);
  });

  it("UTILITY con promoción → aviso de recategorización a MARKETING", () => {
    const r = reglasMeta({ ...base, body_text: "Hola {{1}}, tu pedido está listo. Aprovecha 20% de descuento hoy." });
    expect(r.join()).toMatch(/MARKETING/);
    // En Marketing esa misma promoción no es problema de categoría.
    expect(reglasMeta({ ...base, category: "Marketing", body_text: "Hola {{1}}, aprovecha 20% de descuento en la guía hoy." }).join()).not.toMatch(/aprobará como MARKETING/);
  });

  it("promesas de peso o resultado garantizado", () => {
    expect(reglasMeta({ ...base, category: "Marketing", body_text: "Hola {{1}}, con la chía vas a bajar de peso rápido, te lo enviamos hoy." }).join()).toMatch(/engañosas/);
  });

  it("acortadores, MAYÚSCULAS y signos repetidos", () => {
    expect(reglasMeta({ ...base, body_text: "Hola {{1}}, mira tu pedido en bit.ly/abc cuando puedas, gracias" }).join()).toMatch(/acortadores/);
    expect(reglasMeta({ ...base, body_text: "HOLA {{1}}, TU PEDIDO YA ESTÁ LISTO PARA ENVIARSE HOY MISMO A TU CASA" }).join()).toMatch(/MAYÚSCULAS/);
    expect(reglasMeta({ ...base, body_text: "Hola {{1}}, tu pedido ya está listo!!! te avisamos pronto" }).join()).toMatch(/Signos repetidos/);
  });

  it("llegan al formulario como avisos «regla_meta»", () => {
    const avisos = analizarPlantilla({ ...base, body_text: "{{1}}" });
    expect(avisos.some((a) => a.code === "regla_meta" && a.mensaje)).toBe(true);
  });
});

describe("plantillas por Botcake", () => {
  afterEach(() => vi.restoreAllMocks());

  it("traduce los componentes de Graph al formato de Botcake", () => {
    expect(
      componentesParaBotcake([
        { type: "header", parameters: [{ type: "image", image: { link: "https://x.test/a.jpg" } }] },
        { type: "body", parameters: [{ type: "text", text: "Ana" }, { type: "text", text: "99" }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "ABC" }] },
      ]),
    ).toEqual([
      { type: "HEADER", format: "IMAGE", url: "https://x.test/a.jpg" },
      { type: "BODY", params: [{ key: "{{1}}", value: "Ana" }, { key: "{{2}}", value: "99" }] },
      { type: "BUTTONS", buttons: [{ type: "URL", index: 0, params: [{ key: "{{1}}", index: 0, value: "ABC" }] }] },
    ]);
  });

  it("manda la plantilla aprobada por send_content con su id de Meta", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: true }), { status: 200 }),
    );
    await sendTemplateMessage({
      phoneNumberId: "botcake:waba_1",
      accessToken: "clave",
      to: "5215512345678",
      templateName: "seguimiento",
      language: "es_MX",
      params: ["Ana"],
      template: { meta_template_id: "123456", category: "Marketing", body_text: "Hola {{1}}, ¿sigues interesada en la guía?" } as never,
    });
    const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(body.psid).toBe("wa_5215512345678");
    expect(body.data.content.messages[0]).toMatchObject({
      type: "whatsapp_message_template",
      template_id: "123456",
      language: "es_MX",
      category: "MARKETING",
    });
  });

  it("sin id de Meta pide sincronizar primero", async () => {
    await expect(
      sendTemplateMessage({ phoneNumberId: "botcake:waba_1", accessToken: "c", to: "521", templateName: "x" }),
    ).rejects.toThrow(/sincroniza/);
  });

  it("lee aprobadas, pendientes y rechazadas sin repetir", async () => {
    const t = { id: "1", name: "seguimiento", language: "es_MX", status: "APPROVED", components: [] };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      const data = u.includes("status=APPROVED") ? [t] : u.includes("status=PENDING") ? [t, { ...t, id: "2", name: "otra" }] : [];
      return new Response(JSON.stringify({ success: true, data }), { status: 200 });
    });
    const lista = await listarPlantillasBotcake({ apiKey: "c", phoneNumberId: "botcake:waba_1" });
    expect(lista.map((x) => x.id)).toEqual(["1", "2"]);
  });
});

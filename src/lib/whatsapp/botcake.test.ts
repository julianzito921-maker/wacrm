import { afterEach, describe, expect, it, vi } from "vitest";
import { aWebhookMeta, esBotcake, leerEvento, numeroDePsid, psidDe } from "./botcake";
import {
  getPhoneNumberHealth,
  sendInteractiveButtons,
  sendMediaMessage,
  sendReactionMessage,
  sendTemplateMessage,
  sendTextMessage,
  sendTypingIndicator,
} from "./meta-api";

const PNID = "botcake:waba_1448524088347366";

function ok() {
  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("botcake helpers", () => {
  it("reconoce conexiones Botcake por prefijo", () => {
    expect(esBotcake(PNID)).toBe(true);
    expect(esBotcake("dapi:x")).toBe(false);
    expect(esBotcake(null)).toBe(false);
  });

  it("convierte psid ↔ wa_id", () => {
    expect(numeroDePsid("wa_5215512345678")).toBe("5215512345678");
    expect(psidDe("+52 1 55 1234 5678")).toBe("wa_5215512345678");
  });
});

describe("leerEvento", () => {
  it("lee el JSON normal", () => {
    expect(
      leerEvento('{"psid":"wa_521","nombre":"Ana","telefono":"","anuncio":"","texto":"Hola"}'),
    ).toEqual({ psid: "wa_521", nombre: "Ana", telefono: "", anuncio: "", texto: "Hola" });
  });

  it("rescata un texto con comillas y saltos que rompen el JSON", () => {
    const raw = '{"psid":"wa_521","nombre":"Ana","telefono":"","anuncio":"","texto":"quiero el "kit"\ny precio"}';
    expect(leerEvento(raw)?.texto).toBe('quiero el "kit"\ny precio');
    expect(leerEvento(raw)?.psid).toBe("wa_521");
  });

  it("vacía las variables que Botcake no llenó", () => {
    expect(
      leerEvento('{"psid":"wa_521","nombre":"{{user_full_name}}","texto":"Hola"}')?.nombre,
    ).toBe("");
  });

  it("sin psid no hay evento", () => {
    expect(leerEvento('{"texto":"Hola"}')).toBeNull();
  });
});

describe("aWebhookMeta", () => {
  const ev = { psid: "wa_5215512345678", nombre: "Ana", telefono: "", anuncio: "", texto: "Hola" };

  it("traduce el texto al formato de Meta", () => {
    const body = aWebhookMeta(ev, PNID, 1769295600000) as {
      entry: Array<{ changes: Array<{ value: Record<string, unknown> }> }>;
    };
    const value = body.entry[0].changes[0].value;
    expect(value.metadata).toEqual({ display_phone_number: "", phone_number_id: PNID });
    expect(value.contacts).toEqual([{ profile: { name: "Ana" }, wa_id: "5215512345678" }]);
    const [msg] = value.messages as Array<Record<string, unknown>>;
    expect(msg).toMatchObject({
      from: "5215512345678",
      timestamp: "1769295600",
      type: "text",
      text: { body: "Hola" },
    });
    expect(String(msg.id)).toMatch(/^botcake-in-/);
  });

  it("sin texto no manda nada", () => {
    expect(aWebhookMeta({ ...ev, texto: "  " }, PNID)).toBeNull();
  });

  it("pasa el id del anuncio como referral", () => {
    const body = aWebhookMeta({ ...ev, anuncio: "120201" }, PNID) as {
      entry: Array<{ changes: Array<{ value: { messages: Array<Record<string, unknown>> } }> }>;
    };
    expect(body.entry[0].changes[0].value.messages[0].referral).toEqual({
      source_type: "ad",
      source_id: "120201",
    });
  });
});

describe("meta-api desvía a Botcake", () => {
  afterEach(() => vi.restoreAllMocks());

  it("texto por send_content con access-token y psid", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(ok());
    const res = await sendTextMessage({
      phoneNumberId: PNID,
      accessToken: "clave",
      to: "5215512345678",
      text: "Hola Ana",
    });
    expect(res.messageId).toMatch(/^botcake-/);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://botcake.io/api/public_api/v1/pages/waba_1448524088347366/flows/send_content",
    );
    expect((init.headers as Record<string, string>)["access-token"]).toBe("clave");
    expect(JSON.parse(init.body as string)).toEqual({
      psid: "wa_5215512345678",
      data: { version: "v2", content: { messages: [{ type: "text", text: "Hola Ana" }] } },
    });
  });

  it("documento como file y el pie como texto aparte", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(ok());
    await sendMediaMessage({
      phoneNumberId: PNID,
      accessToken: "clave",
      to: "521",
      kind: "document",
      link: "https://x.test/guia.pdf",
      caption: "Tu guía",
    });
    const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(body.data.content.messages).toEqual([
      { type: "file", url: "https://x.test/guia.pdf" },
      { type: "text", text: "Tu guía" },
    ]);
  });

  it("botones salen como menú numerado", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(ok());
    await sendInteractiveButtons({
      phoneNumberId: PNID,
      accessToken: "clave",
      to: "521",
      bodyText: "¿Qué buscas?",
      buttons: [
        { id: "a", title: "Precio" },
        { id: "b", title: "Envío" },
      ],
    });
    const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
    expect(body.data.content.messages[0].text).toBe("¿Qué buscas?\n\n1. Precio\n2. Envío");
  });

  it("si Botcake dice success:false, falla", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ success: false, message: "psid not found" }), { status: 200 }),
    );
    await expect(
      sendTextMessage({ phoneNumberId: PNID, accessToken: "clave", to: "521", text: "x" }),
    ).rejects.toThrow("psid not found");
  });

  it("plantillas, reacciones, escribiendo y salud no llaman a Meta", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(ok());
    await expect(
      sendTemplateMessage({ phoneNumberId: PNID, accessToken: "c", to: "521", templateName: "t" }),
    ).rejects.toThrow(/Botcake/);
    await sendReactionMessage({
      phoneNumberId: PNID,
      accessToken: "c",
      to: "521",
      targetMessageId: "m",
      emoji: "👍",
    });
    await sendTypingIndicator({ phoneNumberId: PNID, accessToken: "c", messageId: "m" });
    expect(await getPhoneNumberHealth({ phoneNumberId: PNID, accessToken: "c" })).toMatchObject({
      status: "CONNECTED",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

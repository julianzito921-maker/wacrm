import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyMetaWebhookSignature } from "@/lib/whatsapp/webhook-signature";

const fila: Record<string, unknown> = {
  id: "conn-1",
  phone_number_id: "botcake:waba_123",
  verify_token: "enc:secreto-url",
  app_secret: "enc:secreto-firma",
};

vi.mock("@/lib/flows/admin-client", () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: fila }) }),
      }),
    }),
  }),
}));
vi.mock("@/lib/whatsapp/encryption", () => ({
  decrypt: (v: string) => v.replace(/^enc:/, ""),
}));
const webhookMeta = vi.fn(async (_req: Request) => new Response("ok"));
vi.mock("../../../webhook/route", () => ({ POST: (req: Request) => webhookMeta(req) }));

import { POST } from "./route";

function llamar(token: string, raw: string) {
  return POST(
    new Request(`https://crm.test/api/whatsapp/botcake/conn-1/${token}`, { method: "POST", body: raw }),
    { params: Promise.resolve({ id: "conn-1", token }) },
  );
}

const aviso = '{"psid":"wa_5215512345678","nombre":"Ana","telefono":"","anuncio":"","texto":"Hola"}';

describe("entrada del puente Botcake", () => {
  beforeEach(() => {
    webhookMeta.mockClear();
    fila.phone_number_id = "botcake:waba_123";
  });

  it("rechaza un secreto de URL equivocado", async () => {
    const res = await llamar("otro", aviso);
    expect(res.status).toBe(404);
    expect(webhookMeta).not.toHaveBeenCalled();
  });

  it("no sirve para conexiones que no son de Botcake", async () => {
    fila.phone_number_id = "dapi:cloud-1";
    const res = await llamar("secreto-url", aviso);
    expect(res.status).toBe(404);
  });

  it("pasa el mensaje firmado al webhook de Meta y contesta un bloque vacío", async () => {
    const res = await llamar("secreto-url", aviso);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: "v2", content: { messages: [] } });
    expect(webhookMeta).toHaveBeenCalledTimes(1);
    const req = webhookMeta.mock.calls[0][0];
    const raw = await req.text();
    expect(
      verifyMetaWebhookSignature(raw, req.headers.get("x-hub-signature-256"), ["secreto-firma"]),
    ).toBe(true);
    const value = JSON.parse(raw).entry[0].changes[0].value;
    expect(value.metadata.phone_number_id).toBe("botcake:waba_123");
    expect(value.messages[0].text.body).toBe("Hola");
  });

  it("sin texto no llama al webhook pero responde vacío", async () => {
    const res = await llamar("secreto-url", '{"psid":"wa_521","texto":""}');
    expect(res.status).toBe(200);
    expect(webhookMeta).not.toHaveBeenCalled();
  });
});

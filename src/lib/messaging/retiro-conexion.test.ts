import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "@/lib/flows/fake-db.test-helper";

/**
 * Retiro POR CONEXIÓN de un número baneado: archiva (no borra) su
 * historial, apaga solo lo suyo si hay otros números vivos, borra sus
 * plantillas, apaga el puente de Botcake y deja la conexión inactiva.
 */

const h = vi.hoisted(() => ({
  tablas: {} as Record<string, Array<Record<string, unknown>>>,
  botcake: [] as Array<{ apiKey: string; phoneNumberId: string }>,
}));

vi.mock("@/lib/flows/admin-client", () => ({
  supabaseAdmin: () => createFakeDb(h.tablas as never),
}));
vi.mock("@/lib/whatsapp/encryption", () => ({ decrypt: (v: string) => v.replace(/^enc:/, "") }));
vi.mock("@/lib/whatsapp/botcake", () => ({
  esBotcake: (id: string) => id.startsWith("botcake:"),
  apagarPuenteBotcake: async (a: { apiKey: string; phoneNumberId: string }) => {
    h.botcake.push(a);
  },
}));

import { retirarConexion } from "./retiro";

function base(otraViva: boolean) {
  h.botcake = [];
  h.tablas = {
    whatsapp_connections: [
      {
        id: "baneada",
        account_id: "a1",
        name: "Melani",
        phone_number: "5215652537283",
        display_phone_number: "+5215652537283",
        phone_number_id: "botcake:waba_1",
        waba_id: null,
        access_token: "enc:clave",
        status: "connected",
        active: true,
        is_default: true,
        created_at: "2026-11-01",
      },
      {
        id: "viva",
        account_id: "a1",
        phone_number_id: "123",
        status: otraViva ? "connected" : "disconnected",
        active: otraViva,
      },
    ],
    conversations: [
      { id: "c1", account_id: "a1", contact_id: "k1", connection_id: "baneada", status: "open", archived_at: null },
      { id: "c2", account_id: "a1", contact_id: "k2", connection_id: "baneada", status: "open", archived_at: null },
      // k2 también habla con el número vivo: no se archiva.
      { id: "c3", account_id: "a1", contact_id: "k2", connection_id: "viva", status: "open", archived_at: null },
    ],
    contacts: [
      { id: "k1", account_id: "a1", archived_at: null },
      { id: "k2", account_id: "a1", archived_at: null },
    ],
    flow_runs: [
      { id: "r1", conversation_id: "c1", status: "active" },
      { id: "r3", conversation_id: "c3", status: "active" },
    ],
    outbound_message_queue: [{ id: "q1", conversation_id: "c1", status: "PENDING" }],
    automation_pending_executions: [
      { id: "e1", contact_id: "k1", status: "pending" },
      { id: "e2", contact_id: "k2", status: "pending" },
    ],
    flows: [
      { id: "f-esta", account_id: "a1", status: "active", connection_id: "baneada" },
      { id: "f-cuenta", account_id: "a1", status: "active", connection_id: null },
      { id: "f-otra", account_id: "a1", status: "active", connection_id: "viva" },
    ],
    automations: [{ id: "au1", account_id: "a1", is_active: true }],
    message_templates: [
      { id: "t1", account_id: "a1", connection_id: "baneada" },
      { id: "t2", account_id: "a1", connection_id: "viva" },
    ],
    messaging_alerts: [],
  };
}

const fila = (t: string, id: string) => h.tablas[t].find((r) => r.id === id)!;

describe("retiro por conexión", () => {
  beforeEach(() => base(true));

  it("archiva solo lo de ese número y no borra nada", async () => {
    const r = await retirarConexion("baneada", "BANNED");
    expect(r.errores).toEqual([]);
    expect(fila("conversations", "c1").archived_at).toBeTruthy();
    expect(fila("conversations", "c2").archived_at).toBeTruthy();
    expect(fila("conversations", "c3").archived_at).toBeNull();
    expect(fila("contacts", "k1").archived_at).toBeTruthy();
    expect(fila("contacts", "k2").archived_at).toBeNull();
    expect(h.tablas.conversations).toHaveLength(3);
    expect(h.tablas.contacts).toHaveLength(2);
    expect(r).toMatchObject({ conversacionesArchivadas: 2, contactosArchivados: 1 });
  });

  it("corta corridas, cola y esperas solo de ese número", async () => {
    await retirarConexion("baneada", "BANNED");
    expect(fila("flow_runs", "r1").status).toBe("cancelled");
    expect(fila("flow_runs", "r3").status).toBe("active");
    expect(fila("outbound_message_queue", "q1").status).toBe("CANCELLED");
    expect(fila("automation_pending_executions", "e1").status).toBe("expired");
    expect(fila("automation_pending_executions", "e2").status).toBe("pending");
  });

  it("con otro número vivo: apaga solo sus flujos y deja las automatizaciones", async () => {
    await retirarConexion("baneada", "BANNED");
    expect(fila("flows", "f-esta").status).toBe("draft");
    expect(fila("flows", "f-cuenta").status).toBe("active");
    expect(fila("flows", "f-otra").status).toBe("active");
    expect(fila("automations", "au1").is_active).toBe(true);
  });

  it("sin otro número vivo: apaga también los flujos de la cuenta y las automatizaciones", async () => {
    base(false);
    await retirarConexion("baneada", "BANNED");
    expect(fila("flows", "f-cuenta").status).toBe("draft");
    expect(fila("automations", "au1").is_active).toBe(false);
  });

  it("borra sus plantillas, apaga Botcake, deja la conexión inactiva y la ficha", async () => {
    const r = await retirarConexion("baneada", "BANNED");
    expect(h.tablas.message_templates.map((t) => t.id)).toEqual(["t2"]);
    expect(h.botcake).toEqual([{ apiKey: "clave", phoneNumberId: "botcake:waba_1" }]);
    expect(fila("whatsapp_connections", "baneada")).toMatchObject({
      active: false,
      is_default: false,
      status: "disconnected",
      health_status: "blocked",
    });
    expect(h.tablas.messaging_alerts[0]).toMatchObject({ regla: "numero_retirado" });
    expect(r).toMatchObject({ botcakeApagado: true, conexionDesactivada: true });
  });
});

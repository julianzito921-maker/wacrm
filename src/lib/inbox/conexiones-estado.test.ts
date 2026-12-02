import { describe, expect, it } from "vitest";
import { numeroVisible, resumenConexiones, viaDeConexion, type ConexionBandeja } from "./conexiones-estado";

const base: ConexionBandeja = {
  id: "c1",
  name: "Melani Aguilar Makeup",
  phone_number: "5215652537283",
  display_phone_number: "+5215652537283",
  phone_number_id: "botcake:waba_1448524088347366",
  status: "connected",
  active: true,
  badge_color: "#6366f1",
  health_status: null,
  health_reason: null,
};

describe("barra de conexiones de la bandeja", () => {
  it("un número en whatsapp_connections cuenta como conectado (antes salía el aviso)", () => {
    const r = resumenConexiones([base]);
    expect(r.hayConectada).toBe(true);
    expect(r.activas[0]).toMatchObject({ estado: "conectada", via: "Botcake", numero: "+52 1 56 5253 7283" });
  });

  it("sin números, o solo apagados/desconectados → aviso", () => {
    expect(resumenConexiones([]).hayConectada).toBe(false);
    expect(resumenConexiones([{ ...base, active: false }]).hayConectada).toBe(false);
    expect(resumenConexiones([{ ...base, status: "disconnected" }]).hayConectada).toBe(false);
  });

  it("los apagados a mano no se listan", () => {
    const r = resumenConexiones([base, { ...base, id: "c2", active: false }]);
    expect(r.activas.map((c) => c.id)).toEqual(["c1"]);
  });

  it("un número restringido sigue conectado pero marcado con problema", () => {
    const r = resumenConexiones([{ ...base, health_status: "restricted" }]);
    expect(r.hayConectada).toBe(true);
    expect(r.activas[0].estado).toBe("con_problema");
  });

  it("dice por dónde entra cada número", () => {
    expect(viaDeConexion("botcake:waba_1")).toBe("Botcake");
    expect(viaDeConexion("dapi:cloud-abc")).toBe("D-API oficial");
    expect(viaDeConexion("dapi:wacrm-abc")).toBe("D-API (QR)");
    expect(viaDeConexion("123456789")).toBe("API oficial");
  });

  it("formatea números de México", () => {
    expect(numeroVisible({ display_phone_number: null, phone_number: "525512345678" })).toBe("+52 55 1234 5678");
    expect(numeroVisible({ display_phone_number: "", phone_number: "" })).toBe("");
  });
});

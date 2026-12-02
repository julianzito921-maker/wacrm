"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { WifiOff } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  COLUMNAS_CONEXION_BANDEJA,
  resumenConexiones,
  type ConexionBandeja,
} from "@/lib/inbox/conexiones-estado";

/**
 * Barra superior de la bandeja: qué números están conectados (nombre,
 * número y por dónde entran) o, si no hay ninguno, el aviso con el enlace
 * a Conexiones. Se recarga al volver a la pestaña y cuando cambia una
 * conexión, así un número nuevo aparece sin recargar la página.
 */
export function ConexionesBar() {
  const t = useTranslations("Inbox.page");
  const [filas, setFilas] = useState<ConexionBandeja[] | null>(null);

  const cargar = useCallback(async () => {
    const { data, error } = await createClient()
      .from("whatsapp_connections")
      .select(COLUMNAS_CONEXION_BANDEJA)
      .order("created_at", { ascending: true });
    // Un error de lectura no es «sin WhatsApp»: no se muestra el aviso.
    if (error) return;
    setFilas((data ?? []) as unknown as ConexionBandeja[]);
  }, []);

  useEffect(() => {
    void cargar();
    const alVolver = () => {
      if (document.visibilityState === "visible") void cargar();
    };
    document.addEventListener("visibilitychange", alVolver);
    const canal = createClient()
      .channel("bandeja-conexiones")
      .on("postgres_changes", { event: "*", schema: "public", table: "whatsapp_connections" }, () => {
        void cargar();
      })
      .subscribe();
    return () => {
      document.removeEventListener("visibilitychange", alVolver);
      void createClient().removeChannel(canal);
    };
  }, [cargar]);

  if (filas === null) return null;
  const { activas, hayConectada } = resumenConexiones(filas);

  if (!hayConectada) {
    return (
      <div className="flex shrink-0 items-center justify-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2">
        <WifiOff className="h-4 w-4 text-amber-400" />
        <p className="text-xs text-amber-400">
          {t("whatsappNotConnected")}{" "}
          <Link href="/connections" className="underline underline-offset-2">
            {t("goToConnections")}
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="border-border flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-1.5">
      <span className="text-muted-foreground text-[11px] font-medium">{t("connectedNumbers")}</span>
      {activas.map((c) => (
        <span key={c.id} className="flex items-center gap-1.5 text-[11px]" title={c.health_reason ?? undefined}>
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              c.estado === "conectada" && "bg-emerald-500",
              c.estado === "con_problema" && "bg-amber-500",
              c.estado === "desconectada" && "bg-red-500",
            )}
          />
          <span className="font-medium" style={c.badge_color ? { color: c.badge_color } : undefined}>
            {c.name || c.numero || "WhatsApp"}
          </span>
          {c.numero && <span className="text-muted-foreground">{c.numero}</span>}
          <span className="text-muted-foreground">· {c.via}</span>
          {c.estado === "desconectada" && <span className="text-red-500">· {t("connectionDisconnected")}</span>}
          {c.estado === "con_problema" && <span className="text-amber-500">· {t("connectionProblem")}</span>}
        </span>
      ))}
    </div>
  );
}

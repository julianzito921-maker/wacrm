/**
 * Prompt del agente, armado como en Leona con lo que se llenó en
 * «Instrucciones» (si el campo «Prompt» está vacío) más las habilidades,
 * los datos a anotar y los archivos que puede mandar. Las acciones salen
 * con marcas internas que el CRM quita antes de enviar:
 *   [[HABILIDAD:id]]       → ejecuta esa habilidad
 *   [[DATO:campo=valor]]   → guarda el dato en el contacto
 *   [[ARCHIVO:clave]]      → manda ese archivo (ya existía)
 */
import { ESTILOS, OBJETIVOS, type Agente } from "./tipos";
import { hoyEnMexico } from "./marcas";

const OBJETIVO_TEXTO: Record<Agente["instrucciones"]["objetivo"], string> = {
  sell: "Tu objetivo principal es VENDER: resolver la duda y llevar a la persona al siguiente paso de compra.",
  schedule: "Tu objetivo principal es AGENDAR: conseguir día y hora con la persona.",
  answer: "Tu objetivo principal es RESOLVER LA DUDA de la persona, clara y rápido.",
  qualify: "Tu objetivo principal es CALIFICAR: entender si la persona es cliente potencial y qué necesita.",
};

/** Lo que el dueño escribió en «Instrucciones» convertido en prompt. */
export function promptDeInstrucciones(a: Agente): string {
  const i = a.instrucciones;
  if (i.prompt.trim()) return i.prompt.trim();
  const partes: string[] = [];
  partes.push(`Eres ${a.name}, atiendes por WhatsApp.`);
  if (i.que_hace.trim()) partes.push(`Qué haces: ${i.que_hace.trim()}`);
  partes.push(OBJETIVO_TEXTO[i.objetivo]);
  if (i.cliente.trim()) partes.push(`Quién es el cliente: ${i.cliente.trim()}`);
  const estilo = ESTILOS[i.estilo];
  partes.push(`Estilo: ${estilo.titulo} — ${estilo.detalle}.`);
  const ejemplos = i.ejemplos.map((e) => e.trim()).filter(Boolean);
  if (ejemplos.length) {
    partes.push(
      `Escribe como en estos ejemplos (copia el tono, el largo y la forma, no el contenido):\n${ejemplos.map((e) => `- «${e}»`).join("\n")}`,
    );
  }
  if (i.reglas.trim()) partes.push(`Reglas del negocio:\n${i.reglas.trim()}`);
  if (i.nunca_hablar.trim()) partes.push(`Nunca hables de: ${i.nunca_hablar.trim()}.`);
  partes.push(i.emojis ? "Emojis con moderación: máximo uno por mensaje." : "No uses emojis.");
  partes.push(`Objetivo interno (el cliente no lo ve): ${OBJETIVOS[i.objetivo]}.`);
  return partes.join("\n\n");
}

/** Prompt completo del agente: instrucciones + conocimiento + acciones. */
export function promptDelAgente(a: Agente, opciones: { firmarAhora?: boolean } = {}): string {
  const partes = [promptDeInstrucciones(a)];

  if (a.conocimiento.trim()) {
    partes.push(`LO QUE SABES (úsalo para responder; si algo no está aquí, no lo inventes):\n${a.conocimiento.trim()}`);
  }

  const habilidades = a.habilidades.filter((h) => h.activa && h.situacion.trim() && h.accion !== "call_mcp");
  if (habilidades.length) {
    partes.push(
      `HABILIDADES (además de conversar). Cuando ocurra una de estas situaciones, escribe su marca en una línea aparte, una sola vez; la marca nunca la ve el cliente:\n${habilidades
        .map((h) => {
          const extra =
            h.accion === "fill_field" && h.campo
              ? ` (y anota el valor con [[DATO:${h.campo}=valor]])`
              : h.accion === "compose_message" && h.mensaje
                ? ` (tu mensaje: ${h.mensaje})`
                : h.respuesta === "none"
                  ? " (no escribas nada más que la marca)"
                  : "";
          if (h.cuando === "on_date") {
            return `- Si ${h.situacion.trim()} y el cliente dice una fecha → [[HABILIDAD:${h.id}@AAAA-MM-DD]] con ESA fecha (y hora si la dijo: @AAAA-MM-DD HH:MM)${extra}`;
          }
          return `- Si ${h.situacion.trim()} → [[HABILIDAD:${h.id}]]${extra}`;
        })
        .join("\n")}`,
    );
  }

  const campos = a.campos.filter((c) => c.activo && c.campo);
  if (campos.length) {
    partes.push(
      `DATOS A ANOTAR (tarea secundaria: no conviertas el chat en un formulario ni los pidas todos). Si el cliente los dice, anótalos con [[DATO:campo=valor]]:\n${campos
        .map((c) => `- ${c.campo}: ${c.descripcion || c.campo}`)
        .join("\n")}`,
    );
  }

  if (a.archivos.length) {
    partes.push(
      `ARCHIVOS QUE PUEDES MANDAR cuando el cliente los pida (escribe la marca en una línea aparte):\n${a.archivos
        .map((f) => `- ${f.nombre} → [[ARCHIVO:${f.clave}]]`)
        .join("\n")}`,
    );
  }

  if (habilidades.some((h) => h.cuando === "on_date")) {
    partes.push(`Hoy es ${hoyEnMexico()} (hora de México). Convierte «mañana», «el viernes», «el 15» a la fecha exacta.`);
  }

  if (opciones.firmarAhora) {
    partes.push(`Termina tu PRIMER mensaje con tu nombre: «— ${a.name}».`);
  }
  return partes.join("\n\n");
}

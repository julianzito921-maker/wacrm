'use client';

/**
 * Editor de un agente de IA, igual al de Leona: 7 pestañas (Foto,
 * Instrucciones, Habilidades, Conocimiento, Recolección de datos,
 * Configuración, Herramientas externas) y la «Prueba en vivo» a la
 * derecha. Todo se guarda junto con «Guardar».
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeft, Download, Loader2, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  ACCIONES,
  CONFIG_INICIAL,
  ESTILOS,
  MAX_DESCRIPCION_CAMPO,
  MAX_FUNCION,
  MAX_NOMBRE_CAMPO,
  MAX_SEGUIMIENTOS,
  MAX_SITUACION,
  MOTORES,
  OBJETIVOS,
  clave,
  type Agente,
  type CampoDato,
  type Habilidad,
  type Seguimiento,
} from '@/lib/agentes/tipos';
import { AvatarAgente, AVATARES } from './avatar-agente';

const PESTANAS = [
  'Foto',
  'Instrucciones',
  'Habilidades',
  'Conocimiento',
  'Recolección de datos',
  'Configuración',
  'Herramientas externas',
] as const;
type Pestana = (typeof PESTANAS)[number];

const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const nuevoId = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

function Seccion({ titulo, detalle, children, extra }: { titulo: string; detalle?: string; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <section className="border-border bg-card space-y-3 rounded-xl border p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{titulo}</h3>
          {detalle && <p className="text-muted-foreground text-xs">{detalle}</p>}
        </div>
        {extra}
      </div>
      {children}
    </section>
  );
}

function Interruptor({ titulo, detalle, valor, onChange }: { titulo: string; detalle?: string; valor: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1">
      <div>
        <p className="text-sm">{titulo}</p>
        {detalle && <p className="text-muted-foreground text-xs">{detalle}</p>}
      </div>
      <Switch checked={valor} onCheckedChange={(v) => onChange(v === true)} />
    </div>
  );
}

const campoTexto = 'border-border bg-muted w-full rounded-lg border p-2 text-sm';

/** «Exportar»: baja el agente como JSON (sin ids) para importarlo en otra cuenta. */
function exportarAgente(a: Agente) {
  const { id: _id, account_id: _cuenta, is_default: _pred, ...resto } = a;
  void _id;
  void _cuenta;
  void _pred;
  const json = JSON.stringify({ tipo: 'agente-ia', version: 1, exportado: new Date().toISOString(), agente: resto }, null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = `agente-${a.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'ia'}.json`;
  enlace.click();
  URL.revokeObjectURL(url);
}

export function AgenteEditor({ id }: { id: string }) {
  const [agente, setAgente] = useState<Agente | null>(null);
  const [pestana, setPestana] = useState<Pestana>('Instrucciones');
  const [guardando, setGuardando] = useState(false);
  const [cambios, setCambios] = useState(false);
  const [flujos, setFlujos] = useState<Array<{ id: string; name: string }>>([]);
  const [etiquetas, setEtiquetas] = useState<string[]>([]);

  useEffect(() => {
    void (async () => {
      const res = await fetch(`/api/agentes/${id}`);
      const body = (await res.json().catch(() => ({}))) as { agente?: Agente };
      if (body.agente) setAgente(body.agente);
      else toast.error('No se encontró el agente');
      const db = createClient();
      const [{ data: fl }, { data: tg }] = await Promise.all([
        db.from('flows').select('id, name').neq('status', 'archived').order('name'),
        db.from('tags').select('name').order('name'),
      ]);
      setFlujos((fl ?? []) as Array<{ id: string; name: string }>);
      setEtiquetas(((tg ?? []) as Array<{ name: string }>).map((t) => t.name));
    })();
  }, [id]);

  const cambiar = useCallback((fn: (a: Agente) => Agente) => {
    setAgente((a) => (a ? fn(a) : a));
    setCambios(true);
  }, []);
  const ins = <K extends keyof Agente['instrucciones']>(k: K, v: Agente['instrucciones'][K]) =>
    cambiar((a) => ({ ...a, instrucciones: { ...a.instrucciones, [k]: v } }));
  const cfg = <K extends keyof Agente['configuracion']>(k: K, v: Agente['configuracion'][K]) =>
    cambiar((a) => ({ ...a, configuracion: { ...a.configuracion, [k]: v } }));

  const guardar = async () => {
    if (!agente) return;
    setGuardando(true);
    try {
      const res = await fetch(`/api/agentes/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(agente),
      });
      const body = (await res.json().catch(() => ({}))) as { agente?: Agente; error?: string };
      if (!res.ok || !body.agente) throw new Error(body.error || 'No se pudo guardar');
      setAgente(body.agente);
      setCambios(false);
      toast.success('Agente guardado');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo guardar');
    } finally {
      setGuardando(false);
    }
  };

  if (!agente) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 p-6 text-sm">
        <Loader2 className="size-4 animate-spin" /> Cargando agente…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/agents" className="text-muted-foreground hover:text-foreground text-xs">
            <ArrowLeft className="mr-1 inline size-3.5" />
            Agentes de IA
          </Link>
          <AvatarAgente avatar={agente.avatar_url} nombre={agente.name} className="size-9" />
          <Input
            value={agente.name}
            onChange={(e) => cambiar((a) => ({ ...a, name: e.target.value.slice(0, 60) }))}
            className="h-9 w-48 text-base font-semibold"
            aria-label="Nombre del agente"
          />
          {cambios && <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-500">Sin guardar</span>}
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs">
            <Switch checked={agente.is_active} onCheckedChange={(v) => cambiar((a) => ({ ...a, is_active: v === true }))} />
            Activo
          </label>
          <label className="flex items-center gap-2 text-xs">
            <Switch checked={agente.is_default} onCheckedChange={(v) => cambiar((a) => ({ ...a, is_default: v === true }))} />
            Predeterminado
          </label>
          <Button variant="outline" onClick={() => exportarAgente(agente)}>
            <Download className="mr-1 size-4" /> Exportar
          </Button>
          <Button onClick={() => void guardar()} disabled={guardando}>
            {guardando && <Loader2 className="mr-1 size-4 animate-spin" />}
            Guardar
          </Button>
        </div>
      </div>

      <div className="border-border flex flex-wrap gap-1 border-b">
        {PESTANAS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => setPestana(p)}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm',
              pestana === p ? 'border-primary text-foreground font-medium' : 'text-muted-foreground border-transparent hover:text-foreground',
            )}
          >
            {p}
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <div className="space-y-4">
          {pestana === 'Foto' && (
            <Seccion titulo="Foto" detalle="Elige un avatar o pega el enlace de una foto (https).">
              <div className="flex items-center gap-4">
                <AvatarAgente avatar={agente.avatar_url} nombre={agente.name} className="size-24 text-5xl" />
                <Input
                  placeholder="https://… (JPEG, PNG o WebP)"
                  value={agente.avatar_url?.startsWith('https://') ? agente.avatar_url : ''}
                  onChange={(e) => cambiar((a) => ({ ...a, avatar_url: e.target.value.trim() || null }))}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                {AVATARES.map((e) => (
                  <button
                    key={e}
                    type="button"
                    onClick={() => cambiar((a) => ({ ...a, avatar_url: `emoji:${e}` }))}
                    className={cn(
                      'border-border flex size-14 items-center justify-center rounded-xl border text-3xl',
                      agente.avatar_url === `emoji:${e}` && 'border-primary ring-primary ring-2',
                    )}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </Seccion>
          )}

          {pestana === 'Instrucciones' && (
            <>
              <Seccion titulo="Identidad">
                <label className="text-xs font-medium">Función (solo tú la ves)</label>
                <Input
                  value={agente.instrucciones.funcion}
                  maxLength={MAX_FUNCION}
                  onChange={(e) => ins('funcion', e.target.value)}
                  placeholder="Ej.: closer del kit. Solo tú lo ves, el cliente no"
                />
                <p className="text-muted-foreground text-right text-[10px]">{agente.instrucciones.funcion.length}/{MAX_FUNCION}</p>
                <label className="text-xs font-medium">Qué hace</label>
                <textarea
                  className={campoTexto}
                  rows={2}
                  value={agente.instrucciones.que_hace}
                  onChange={(e) => ins('que_hace', e.target.value)}
                  placeholder="Ej.: resuelve la duda del anuncio y manda al flujo"
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-medium">Objetivo principal</label>
                    <select
                      className={campoTexto}
                      value={agente.instrucciones.objetivo}
                      onChange={(e) => ins('objetivo', e.target.value as Agente['instrucciones']['objetivo'])}
                    >
                      {Object.entries(OBJETIVOS).map(([v, t]) => (
                        <option key={v} value={v}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-medium">Quién es el cliente</label>
                    <Input
                      value={agente.instrucciones.cliente}
                      onChange={(e) => ins('cliente', e.target.value)}
                      placeholder="Ej.: mujer de 25 a 40 que vio el anuncio"
                    />
                  </div>
                </div>
              </Seccion>
              <Seccion titulo="Estilo">
                <div className="grid gap-2 sm:grid-cols-2">
                  {Object.entries(ESTILOS).map(([v, e]) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => ins('estilo', v as Agente['instrucciones']['estilo'])}
                      className={cn(
                        'border-border rounded-lg border p-3 text-left',
                        agente.instrucciones.estilo === v && 'border-primary bg-primary/10',
                      )}
                    >
                      <p className="text-sm font-medium">{e.titulo}</p>
                      <p className="text-muted-foreground text-xs">{e.detalle}</p>
                    </button>
                  ))}
                </div>
              </Seccion>
              <Seccion titulo="Escribe 3 mensajes como los dirías tú" detalle="Copia cómo escribes. Es lo que más cambia la conversación.">
                {[0, 1, 2].map((i) => (
                  <textarea
                    key={i}
                    className={campoTexto}
                    rows={2}
                    value={agente.instrucciones.ejemplos[i]}
                    onChange={(e) => {
                      const ej = [...agente.instrucciones.ejemplos] as Agente['instrucciones']['ejemplos'];
                      ej[i] = e.target.value;
                      ins('ejemplos', ej);
                    }}
                    placeholder={i === 0 ? 'Hola, vi que te interesó. El kit sale 199 con envío…' : `Mensaje ${i + 1}`}
                  />
                ))}
              </Seccion>
              <Seccion titulo="Reglas de tu negocio">
                <textarea
                  className={campoTexto}
                  rows={3}
                  value={agente.instrucciones.reglas}
                  onChange={(e) => ins('reglas', e.target.value)}
                  placeholder="Ej.: envío gratis arriba de 199. Sin descuento fuera de la oferta."
                />
                <label className="text-xs font-medium">Nunca hablar de</label>
                <Input
                  value={agente.instrucciones.nunca_hablar}
                  onChange={(e) => ins('nunca_hablar', e.target.value)}
                  placeholder="Ej.: política, competencia, promesa de resultado"
                />
                <Interruptor
                  titulo="Usar emojis"
                  detalle="Con moderación, máximo uno por mensaje"
                  valor={agente.instrucciones.emojis}
                  onChange={(v) => ins('emojis', v)}
                />
              </Seccion>
              <Seccion titulo="Prompt" detalle="Opcional. Si queda vacío, usa lo que llenaste arriba.">
                <textarea
                  className={cn(campoTexto, 'font-mono text-xs')}
                  rows={8}
                  value={agente.instrucciones.prompt}
                  onChange={(e) => ins('prompt', e.target.value)}
                  placeholder="Opcional. Si queda vacío, usa lo que llenaste arriba."
                />
              </Seccion>
            </>
          )}

          {pestana === 'Habilidades' && (
            <>
              <Seccion
                titulo="Habilidades"
                detalle="Además de conversar: describes la situación y eliges lo que hace."
                extra={<span className="text-muted-foreground text-xs">{agente.habilidades.filter((h) => h.activa).length} activas</span>}
              >
                {agente.habilidades.map((h) => (
                  <HabilidadCard
                    key={h.id}
                    h={h}
                    flujos={flujos}
                    etiquetas={etiquetas}
                    onChange={(n) => cambiar((a) => ({ ...a, habilidades: a.habilidades.map((x) => (x.id === h.id ? n : x)) }))}
                    onQuitar={() => cambiar((a) => ({ ...a, habilidades: a.habilidades.filter((x) => x.id !== h.id) }))}
                  />
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    cambiar((a) => ({
                      ...a,
                      habilidades: [
                        ...a.habilidades,
                        { id: nuevoId(), situacion: '', accion: 'trigger_flow', cuando: 'now', respuesta: 'before', activa: true },
                      ],
                    }))
                  }
                >
                  <Plus className="mr-1 size-4" /> Nueva habilidad
                </Button>
                <p className="bg-primary/5 text-muted-foreground rounded-lg p-3 text-xs">
                  <b>¿Y dentro del flujo?</b> El agente sigue activo hasta que alguien lo apague en el chat, en el bloque del flujo o en
                  la configuración del agente.
                </p>
              </Seccion>
              <Seccion
                titulo="Follow-up"
                detalle="El agente vuelve a escribir solo si el lead se queda en silencio. Hasta 5. Solo dentro de las 24 h de WhatsApp."
                extra={<span className="text-muted-foreground text-xs">{agente.seguimientos.length}/{MAX_SEGUIMIENTOS}</span>}
              >
                {agente.seguimientos.map((s, i) => (
                  <SeguimientoCard
                    key={s.id}
                    n={i + 1}
                    s={s}
                    flujos={flujos}
                    onChange={(n) => cambiar((a) => ({ ...a, seguimientos: a.seguimientos.map((x) => (x.id === s.id ? n : x)) }))}
                    onQuitar={() => cambiar((a) => ({ ...a, seguimientos: a.seguimientos.filter((x) => x.id !== s.id) }))}
                  />
                ))}
                {agente.seguimientos.length < MAX_SEGUIMIENTOS && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      cambiar((a) => ({
                        ...a,
                        seguimientos: [
                          ...a.seguimientos,
                          { id: nuevoId(), esperar: 2, unidad: 'hours', dias: [], desde: '09:00', hasta: '18:00', modo: 'agente' },
                        ],
                      }))
                    }
                  >
                    <Plus className="mr-1 size-4" /> Nuevo follow-up
                  </Button>
                )}
              </Seccion>
            </>
          )}

          {pestana === 'Conocimiento' && (
            <Seccion
              titulo="Conocimiento"
              detalle="Lo que el agente sabe de la oferta: producto, precio, envío, formas de pago, preguntas frecuentes. Si algo no está aquí, no lo inventa. La base de conocimiento y el catálogo de la cuenta también se usan."
            >
              <textarea
                className={campoTexto}
                rows={16}
                value={agente.conocimiento}
                onChange={(e) => cambiar((a) => ({ ...a, conocimiento: e.target.value }))}
                placeholder="Ej.: El kit son 150 patrones en PDF. Aporte voluntario desde $100 MXN. Pago por SPEI u OXXO…"
              />
            </Seccion>
          )}

          {pestana === 'Recolección de datos' && (
            <>
              <Seccion
                titulo="Lo que el agente puede anotar"
                detalle="Descripción + nombre del campo. Tarea secundaria: lo guarda si aparece, sin volver el chat un formulario."
              >
                {agente.campos.map((c) => (
                  <CampoCard
                    key={c.id}
                    c={c}
                    onChange={(n) => cambiar((a) => ({ ...a, campos: a.campos.map((x) => (x.id === c.id ? n : x)) }))}
                    onQuitar={() => cambiar((a) => ({ ...a, campos: a.campos.filter((x) => x.id !== c.id) }))}
                  />
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => cambiar((a) => ({ ...a, campos: [...a.campos, { id: nuevoId(), descripcion: '', campo: '', activo: true }] }))}
                >
                  <Plus className="mr-1 size-4" /> Nuevo campo
                </Button>
                <p className="text-muted-foreground text-xs">
                  Se guarda en los campos personalizados del contacto. Cliente antiguo no responde de nuevo lo que ya sabes.
                </p>
              </Seccion>
              <Seccion titulo="Archivos que puede enviar" detalle="Nombre de lo que es el archivo y su enlace (https). Lo manda cuando el cliente lo pide.">
                {agente.archivos.map((f, i) => (
                  <div key={i} className="grid items-center gap-2 sm:grid-cols-[1fr_1.4fr_120px_auto]">
                    <Input
                      value={f.nombre}
                      placeholder="Ej.: tabla de precios"
                      onChange={(e) =>
                        cambiar((a) => ({
                          ...a,
                          archivos: a.archivos.map((x, j) => (j === i ? { ...x, nombre: e.target.value, clave: clave(e.target.value) } : x)),
                        }))
                      }
                    />
                    <Input
                      value={f.url}
                      placeholder="https://…/archivo.pdf"
                      onChange={(e) => cambiar((a) => ({ ...a, archivos: a.archivos.map((x, j) => (j === i ? { ...x, url: e.target.value.trim() } : x)) }))}
                    />
                    <select
                      className={campoTexto}
                      value={f.tipo}
                      onChange={(e) =>
                        cambiar((a) => ({
                          ...a,
                          archivos: a.archivos.map((x, j) => (j === i ? { ...x, tipo: e.target.value as typeof f.tipo } : x)),
                        }))
                      }
                    >
                      <option value="document">PDF / documento</option>
                      <option value="image">Imagen</option>
                      <option value="audio">Audio</option>
                      <option value="video">Video</option>
                    </select>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => cambiar((a) => ({ ...a, archivos: a.archivos.filter((_, j) => j !== i) }))}
                      aria-label="Quitar archivo"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => cambiar((a) => ({ ...a, archivos: [...a.archivos, { clave: '', nombre: '', url: '', tipo: 'document' }] }))}
                >
                  <Plus className="mr-1 size-4" /> Nuevo archivo
                </Button>
              </Seccion>
            </>
          )}

          {pestana === 'Configuración' && (
            <>
              <Seccion
                titulo="Búfer de mensajes"
                detalle="El cliente manda la idea partida en 3 o 4 mensajes. El búfer espera a que deje de escribir y responde todo de una vez."
              >
                <div className="flex gap-2">
                  {([0, 3, 5, 8, 12] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => cfg('buffer_segundos', s)}
                      className={cn(
                        'border-border rounded-lg border px-3 py-1.5 text-sm',
                        agente.configuracion.buffer_segundos === s && 'border-primary bg-primary/10',
                      )}
                    >
                      {s === 0 ? 'Sin búfer' : `${s}s`}
                    </button>
                  ))}
                </div>
                <p className="text-muted-foreground text-xs">Cada mensaje nuevo del cliente reinicia la cuenta.</p>
                <Interruptor
                  titulo="Partir en mensajes cortos"
                  detalle="Divide la respuesta en bloques, con «escribiendo…» en el medio."
                  valor={agente.configuracion.partir}
                  onChange={(v) => cfg('partir', v)}
                />
                <Interruptor
                  titulo="Oír el audio del cliente"
                  detalle="Transcribe el audio y lo manda al historial."
                  valor={agente.configuracion.oir_audio}
                  onChange={(v) => cfg('oir_audio', v)}
                />
                <Interruptor
                  titulo="Ver la imagen del cliente"
                  detalle="Lee la foto. El video no entra."
                  valor={agente.configuracion.ver_imagen}
                  onChange={(v) => cfg('ver_imagen', v)}
                />
                <p className="text-muted-foreground text-xs">Responder con audio y las voces llegan en la fase 3.</p>
              </Seccion>
              <Seccion titulo="Límites">
                <Interruptor
                  titulo="Responder solo en horario comercial"
                  detalle="Usa el horario de la cuenta. Fuera de horario, el mensaje queda en la bandeja."
                  valor={agente.configuracion.solo_horario}
                  onChange={(v) => cfg('solo_horario', v)}
                />
                <Interruptor
                  titulo="Apagar cuando un humano asume"
                  detalle="La IA se detiene cuando una persona manda un mensaje desde el CRM."
                  valor={agente.configuracion.parar_con_humano}
                  onChange={(v) => cfg('parar_con_humano', v)}
                />
                <Interruptor
                  titulo="Parar después de respuestas sin avance"
                  detalle="Transfiere a un humano en vez de dar vueltas (sin habilidad ni dato nuevo)."
                  valor={agente.configuracion.parar_sin_avance}
                  onChange={(v) => cfg('parar_sin_avance', v)}
                />
                {agente.configuracion.parar_sin_avance && (
                  <div className="flex items-center gap-2 pl-1 text-xs">
                    Después de
                    <Input
                      type="number"
                      min={2}
                      max={30}
                      className="h-8 w-16"
                      value={agente.configuracion.max_sin_avance}
                      onChange={(e) => cfg('max_sin_avance', Math.max(2, Math.min(30, Number(e.target.value) || CONFIG_INICIAL.max_sin_avance)))}
                    />
                    respuestas seguidas sin avance
                  </div>
                )}
                <Interruptor
                  titulo="Firmar el nombre del agente"
                  detalle="Nombre al final del primer mensaje."
                  valor={agente.configuracion.firmar}
                  onChange={(v) => cfg('firmar', v)}
                />
              </Seccion>
              <Seccion titulo="Motor" detalle="Cuánta cabeza necesita este agente. Se puede cambiar después sin rehacer nada.">
                <div className="grid gap-2 sm:grid-cols-3">
                  {Object.entries(MOTORES).map(([v, m]) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => cfg('motor', v as Agente['configuracion']['motor'])}
                      className={cn('border-border rounded-lg border p-3 text-left', agente.configuracion.motor === v && 'border-primary bg-primary/10')}
                    >
                      <p className="text-sm font-medium">{m.titulo}</p>
                      <p className="text-muted-foreground text-xs">{m.detalle}</p>
                    </button>
                  ))}
                </div>
              </Seccion>
              <Seccion titulo="Si se acaba el saldo de IA con el agente activo" detalle="Deja de responder. Tú eliges qué hace la plataforma en su lugar.">
                {(
                  [
                    ['nada', 'No hacer nada', 'El mensaje llega y el agente se queda callado.'],
                    ['flujo', 'Disparar un flujo', 'Entrega la conversación al flujo elegido.'],
                    ['notificar', 'Enviar una notificación', 'Te avisa por WhatsApp.'],
                  ] as const
                ).map(([v, t, d]) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => cfg('sin_tokens', { ...agente.configuracion.sin_tokens, modo: v })}
                    className={cn(
                      'border-border block w-full rounded-lg border p-3 text-left',
                      agente.configuracion.sin_tokens.modo === v && 'border-primary bg-primary/10',
                    )}
                  >
                    <p className="text-sm font-medium">{t}</p>
                    <p className="text-muted-foreground text-xs">{d}</p>
                  </button>
                ))}
                {agente.configuracion.sin_tokens.modo === 'flujo' && (
                  <SelectorFlujo
                    flujos={flujos}
                    valor={agente.configuracion.sin_tokens.flujo_id}
                    onChange={(v) => cfg('sin_tokens', { ...agente.configuracion.sin_tokens, flujo_id: v })}
                  />
                )}
              </Seccion>
            </>
          )}

          {pestana === 'Herramientas externas' && (
            <Seccion titulo="MCP" detalle="Registra el MCP una vez. En las habilidades, solo eliges cuál usar.">
              <p className="text-muted-foreground text-sm">0 MCPs. Las herramientas externas (MCP) llegan en la fase 3.</p>
            </Seccion>
          )}
        </div>

        <PruebaEnVivo agente={agente} cambios={cambios} />
      </div>
    </div>
  );
}

function SelectorFlujo({ flujos, valor, onChange }: { flujos: Array<{ id: string; name: string }>; valor?: string; onChange: (v: string | undefined) => void }) {
  return (
    <select className={campoTexto} value={valor ?? ''} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">Elegir flujo…</option>
      {flujos.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
    </select>
  );
}

function HabilidadCard({
  h,
  flujos,
  etiquetas,
  onChange,
  onQuitar,
}: {
  h: Habilidad;
  flujos: Array<{ id: string; name: string }>;
  etiquetas: string[];
  onChange: (h: Habilidad) => void;
  onQuitar: () => void;
}) {
  const vaga = h.situacion.trim().length > 0 && h.situacion.trim().length < 15;
  return (
    <div className="border-border space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <Input
          value={h.situacion}
          maxLength={MAX_SITUACION}
          onChange={(e) => onChange({ ...h, situacion: e.target.value })}
          placeholder="Ej.: el cliente pidió pagar o que le manden los datos de pago"
        />
        <span className="text-muted-foreground shrink-0 text-[10px]">
          {h.situacion.length}/{MAX_SITUACION}
        </span>
        <Button size="icon-sm" variant="ghost" onClick={onQuitar} aria-label="Quitar habilidad">
          <Trash2 className="size-4" />
        </Button>
        <Switch checked={h.activa} onCheckedChange={(v) => onChange({ ...h, activa: v === true })} />
      </div>
      {vaga && <p className="text-[11px] text-amber-500">Muy vaga. Describe la situación del cliente.</p>}
      <select className={campoTexto} value={h.accion} onChange={(e) => onChange({ ...h, accion: e.target.value as Habilidad['accion'] })}>
        {Object.entries(ACCIONES).map(([v, t]) => (
          <option key={v} value={v} disabled={v === 'call_mcp'}>
            {t}
            {v === 'call_mcp' ? ' (fase 3)' : ''}
          </option>
        ))}
      </select>
      {h.accion !== 'call_mcp' && (
        <>
          <label className="text-xs font-medium">Cuándo se ejecuta</label>
          <select className={campoTexto} value={h.cuando} onChange={(e) => onChange({ ...h, cuando: e.target.value as Habilidad['cuando'] })}>
            <option value="now">Al momento</option>
            <option value="on_date">El día que el lead diga</option>
          </select>
          {h.cuando === 'on_date' && (
            <p className="text-muted-foreground text-[11px]">
              Se ejecuta el día que diga el cliente, a las 10:00 (o a la hora que diga), hora de México.
            </p>
          )}
        </>
      )}
      {h.accion === 'trigger_flow' && <SelectorFlujo flujos={flujos} valor={h.flujo_id} onChange={(v) => onChange({ ...h, flujo_id: v })} />}
      {h.accion === 'apply_label' && (
        <>
          <Input list={`etq-${h.id}`} value={h.etiqueta ?? ''} onChange={(e) => onChange({ ...h, etiqueta: e.target.value })} placeholder="Buscar o crear etiqueta…" />
          <datalist id={`etq-${h.id}`}>
            {etiquetas.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </>
      )}
      {h.accion === 'fill_field' && (
        <Input value={h.campo ?? ''} onChange={(e) => onChange({ ...h, campo: clave(e.target.value) })} placeholder="Campo del contacto, ej.: fecha_pago" />
      )}
      {h.accion === 'compose_message' && (
        <textarea
          className={campoTexto}
          rows={2}
          value={h.mensaje ?? ''}
          onChange={(e) => onChange({ ...h, mensaje: e.target.value })}
          placeholder="Qué debe decir el agente en esa situación"
        />
      )}
      {h.accion !== 'call_mcp' && (
        <>
          <label className="text-xs font-medium">Respuesta</label>
          <select className={campoTexto} value={h.respuesta} onChange={(e) => onChange({ ...h, respuesta: e.target.value as Habilidad['respuesta'] })}>
            <option value="before">Responde antes</option>
            <option value="after">Responde después</option>
            <option value="none">No responde</option>
          </select>
          <p className="text-muted-foreground text-[11px]">
            {h.respuesta === 'before'
              ? 'Responde ahora y luego ejecuta la acción.'
              : h.respuesta === 'after'
                ? 'Primero la acción y después responde.'
                : 'Solo la acción; el agente no escribe nada.'}
          </p>
        </>
      )}
    </div>
  );
}

function SeguimientoCard({
  n,
  s,
  flujos,
  onChange,
  onQuitar,
}: {
  n: number;
  s: Seguimiento;
  flujos: Array<{ id: string; name: string }>;
  onChange: (s: Seguimiento) => void;
  onQuitar: () => void;
}) {
  return (
    <div className="border-border space-y-2 rounded-lg border p-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">Follow-up {n}</p>
        <Button size="icon-sm" variant="ghost" onClick={onQuitar} aria-label="Quitar follow-up">
          <Trash2 className="size-4" />
        </Button>
      </div>
      <div className="flex items-center gap-2 text-xs">
        Tiempo sin respuesta
        <Input type="number" min={1} className="h-8 w-20" value={s.esperar} onChange={(e) => onChange({ ...s, esperar: Math.max(1, Number(e.target.value) || 1) })} />
        <select className="border-border bg-muted rounded-lg border p-1.5 text-xs" value={s.unidad} onChange={(e) => onChange({ ...s, unidad: e.target.value as Seguimiento['unidad'] })}>
          <option value="minutes">minutos</option>
          <option value="hours">horas</option>
        </select>
      </div>
      <div>
        <p className="text-xs font-medium">Días permitidos</p>
        <div className="mt-1 flex flex-wrap gap-1">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => onChange({ ...s, dias: s.dias.includes(d) ? s.dias.filter((x) => x !== d) : [...s.dias, d] })}
              className={cn('border-border rounded-md border px-2 py-1 text-xs', s.dias.includes(d) && 'border-primary bg-primary/10')}
            >
              {DIAS[d]}
            </button>
          ))}
        </div>
        <p className="text-muted-foreground mt-1 text-[11px]">Ningún día marcado vale la semana entera. Fuera del horario, espera la próxima ventana.</p>
      </div>
      <div className="flex items-center gap-2 text-xs">
        De
        <Input type="time" className="h-8 w-28" value={s.desde} onChange={(e) => onChange({ ...s, desde: e.target.value })} />
        Hasta
        <Input type="time" className="h-8 w-28" value={s.hasta} onChange={(e) => onChange({ ...s, hasta: e.target.value })} />
      </div>
      <select className={campoTexto} value={s.modo} onChange={(e) => onChange({ ...s, modo: e.target.value as Seguimiento['modo'] })}>
        <option value="agente">El agente escribe</option>
        <option value="flujo">Disparar flujo</option>
      </select>
      {s.modo === 'flujo' && <SelectorFlujo flujos={flujos} valor={s.flujo_id} onChange={(v) => onChange({ ...s, flujo_id: v })} />}
    </div>
  );
}

function CampoCard({ c, onChange, onQuitar }: { c: CampoDato; onChange: (c: CampoDato) => void; onQuitar: () => void }) {
  return (
    <div className="border-border grid items-start gap-2 rounded-lg border p-3 sm:grid-cols-[1.5fr_1fr_auto_auto]">
      <div>
        <p className="text-xs font-medium">Descripción</p>
        <Input value={c.descripcion} maxLength={MAX_DESCRIPCION_CAMPO} onChange={(e) => onChange({ ...c, descripcion: e.target.value })} placeholder="Ej.: ciudad donde vive" />
        <p className="text-muted-foreground text-right text-[10px]">{c.descripcion.length}/{MAX_DESCRIPCION_CAMPO}</p>
      </div>
      <div>
        <p className="text-xs font-medium">Campo</p>
        <Input value={c.campo} maxLength={MAX_NOMBRE_CAMPO} onChange={(e) => onChange({ ...c, campo: clave(e.target.value) })} placeholder="ej.: email, ciudad" />
        <p className="text-muted-foreground text-[10px]">Guarda en {`{${c.campo || 'campo'}}`}</p>
      </div>
      <Switch checked={c.activo} onCheckedChange={(v) => onChange({ ...c, activo: v === true })} className="mt-6" />
      <Button size="icon-sm" variant="ghost" onClick={onQuitar} aria-label="Quitar campo" className="mt-5">
        <Trash2 className="size-4" />
      </Button>
    </div>
  );
}

interface Turno {
  rol: 'user' | 'assistant';
  texto: string;
  extra?: string;
}

function PruebaEnVivo({ agente, cambios }: { agente: Agente; cambios: boolean }) {
  const [turnos, setTurnos] = useState<Turno[]>([]);
  const [entrada, setEntrada] = useState('');
  const [enviando, setEnviando] = useState(false);
  const historial = useMemo(() => turnos.filter((t) => t.texto).map((t) => ({ role: t.rol, content: t.texto })), [turnos]);

  const enviar = async () => {
    const texto = entrada.trim();
    if (!texto || enviando) return;
    setEntrada('');
    const nuevos: Turno[] = [...turnos, { rol: 'user', texto }];
    setTurnos(nuevos);
    setEnviando(true);
    try {
      const res = await fetch('/api/ai/playground', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: agente.id, messages: [...historial, { role: 'user', content: texto }] }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        reply?: string;
        error?: string;
        habilidades?: Array<{ situacion: string; accion: keyof typeof ACCIONES; fecha?: { fecha: string; hora?: string } | null }>;
        datos?: Array<{ campo: string; valor: string }>;
      };
      if (!res.ok) throw new Error(body.error || 'No respondió');
      const extra = [
        ...(body.habilidades ?? []).map(
          (h) => `⚡ ${ACCIONES[h.accion]}: ${h.situacion}${h.fecha ? ` → programada ${h.fecha.fecha}${h.fecha.hora ? ` ${h.fecha.hora}` : ''}` : ''}`,
        ),
        ...(body.datos ?? []).map((d) => `📝 ${d.campo} = ${d.valor}`),
      ].join('\n');
      setTurnos([...nuevos, { rol: 'assistant', texto: body.reply ?? '', extra: extra || undefined }]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No respondió');
    } finally {
      setEnviando(false);
    }
  };

  return (
    <aside className="border-border bg-card flex h-[640px] flex-col rounded-xl border lg:sticky lg:top-4">
      <div className="border-border flex items-center justify-between border-b p-3">
        <div className="flex items-center gap-2">
          <AvatarAgente avatar={agente.avatar_url} nombre={agente.name} className="size-7" />
          <span className="text-sm font-medium">{agente.name}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-emerald-500">Prueba en vivo</span>
          <Button size="icon-sm" variant="ghost" onClick={() => setTurnos([])} aria-label="Limpiar conversación" title="Limpiar conversación">
            <RotateCcw className="size-4" />
          </Button>
        </div>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        <p className="text-muted-foreground text-[11px]">
          Pruebas sin WhatsApp: mismo prompt y motor que con clientes reales. Las acciones no se ejecutan, solo se muestran.
          {cambios && ' Guarda para probar los últimos cambios.'}
        </p>
        {turnos.map((t, i) => (
          <div key={i} className={cn('max-w-[85%] rounded-xl px-3 py-2 text-sm whitespace-pre-wrap', t.rol === 'user' ? 'bg-primary/15 ml-auto' : 'bg-muted')}>
            {t.texto || <i className="text-muted-foreground">(no responde)</i>}
            {t.extra && <p className="text-muted-foreground mt-1 border-t pt-1 text-[11px]">{t.extra}</p>}
          </div>
        ))}
        {enviando && <Loader2 className="text-muted-foreground size-4 animate-spin" />}
      </div>
      <div className="border-border flex gap-2 border-t p-3">
        <textarea
          value={entrada}
          onChange={(e) => setEntrada(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void enviar();
            }
          }}
          rows={2}
          placeholder="Escribe como si fueras el cliente…"
          className={cn(campoTexto, 'resize-none')}
        />
        <Button size="icon" onClick={() => void enviar()} disabled={enviando || !entrada.trim()} aria-label="Enviar">
          <Send className="size-4" />
        </Button>
      </div>
    </aside>
  );
}

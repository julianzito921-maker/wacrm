'use client';

/**
 * Lista de agentes de IA (como «Agentes de IA» de Leona): tarjetas con
 * avatar, nombre, función y estado; «Nuevo agente» crea uno y abre su
 * editor. El primero queda como predeterminado.
 */
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2, Plus, Star, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ESTILOS, OBJETIVOS, type Agente } from '@/lib/agentes/tipos';
import { AvatarAgente } from './avatar-agente';
import { BotonesCrearAgente } from './crear-agente-dialogos';

export function ListaAgentes({ puedeEditar }: { puedeEditar: boolean }) {
  const router = useRouter();
  const [agentes, setAgentes] = useState<Agente[] | null>(null);
  const [creando, setCreando] = useState(false);
  const [borrar, setBorrar] = useState<string | null>(null);

  const cargar = async () => {
    const res = await fetch('/api/agentes');
    const body = (await res.json().catch(() => ({}))) as { agentes?: Agente[] };
    setAgentes(body.agentes ?? []);
  };
  useEffect(() => {
    void cargar();
  }, []);

  const crear = async () => {
    setCreando(true);
    try {
      const res = await fetch('/api/agentes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Leo', avatar_url: 'emoji:🦁' }),
      });
      const body = (await res.json().catch(() => ({}))) as { agente?: Agente; error?: string };
      if (!res.ok || !body.agente) throw new Error(body.error || 'No se pudo crear');
      router.push(`/agents/${body.agente.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo crear');
      setCreando(false);
    }
  };

  const eliminar = async (id: string) => {
    const res = await fetch(`/api/agentes/${id}`, { method: 'DELETE' });
    setBorrar(null);
    if (!res.ok) return toast.error('No se pudo eliminar');
    toast.success('Agente eliminado');
    await cargar();
  };

  if (agentes === null) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 text-sm">
        <Loader2 className="size-4 animate-spin" /> Cargando…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">Atendente en WhatsApp que saca dudas y dispara el flujo.</p>
        {puedeEditar && (
          <div className="flex flex-wrap gap-2">
            <BotonesCrearAgente />
            <Button onClick={() => void crear()} disabled={creando}>
              {creando ? <Loader2 className="mr-1 size-4 animate-spin" /> : <Plus className="mr-1 size-4" />}
              Nuevo agente
            </Button>
          </div>
        )}
      </div>

      {agentes.length === 0 ? (
        <div className="border-border rounded-xl border border-dashed p-10 text-center">
          <p className="font-medium">Ningún agente todavía</p>
          <p className="text-muted-foreground text-sm">
            Crea el primero para empezar. Nace apagado: llénalo, pruébalo y enciende «Activo». Mientras no haya un agente activo, responde la IA
            de la cuenta como hasta ahora.
          </p>
          {puedeEditar && (
            <Button className="mt-4" onClick={() => void crear()} disabled={creando}>
              Crear el primer agente
            </Button>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {agentes.map((a) => (
            <div
              key={a.id}
              className={cn('border-border bg-card hover:border-primary/60 cursor-pointer rounded-xl border p-4 transition', !a.is_active && 'opacity-60')}
              onClick={() => router.push(`/agents/${a.id}`)}
            >
              <div className="flex items-start gap-3">
                <AvatarAgente avatar={a.avatar_url} nombre={a.name} className="size-12 text-2xl" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <p className="truncate font-semibold">{a.name}</p>
                    {a.is_default && <Star className="size-3.5 fill-amber-400 text-amber-400" aria-label="Predeterminado" />}
                  </div>
                  <p className="text-muted-foreground truncate text-xs">{a.instrucciones.funcion || 'Sin función escrita'}</p>
                  <p className="text-muted-foreground mt-1 text-[11px]">
                    {OBJETIVOS[a.instrucciones.objetivo]} · {ESTILOS[a.instrucciones.estilo].titulo} ·{' '}
                    {a.habilidades.filter((h) => h.activa).length} habilidades · {a.seguimientos.length} follow-ups
                  </p>
                  <p className={cn('mt-1 text-[11px]', a.is_active ? 'text-emerald-500' : 'text-muted-foreground')}>
                    {a.is_active ? 'Activo' : 'Apagado'}
                    {a.is_default ? ' · predeterminado' : ''}
                  </p>
                </div>
                {puedeEditar &&
                  (borrar === a.id ? (
                    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" variant="destructive" onClick={() => void eliminar(a.id)}>
                        Sí
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setBorrar(null)}>
                        No
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Eliminar agente"
                      onClick={(e) => {
                        e.stopPropagation();
                        setBorrar(a.id);
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

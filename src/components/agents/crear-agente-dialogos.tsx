'use client';

/**
 * Botones de la lista de agentes, como en Leona: Importar, Modelos,
 * Crear con IA. Todo agente nuevo nace APAGADO y abre su editor.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { FileUp, LayoutTemplate, Loader2, Sparkles } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { MODELOS } from '@/lib/agentes/modelos';
import { AvatarAgente } from './avatar-agente';

async function crearAgente(body: Record<string, unknown>, ruta = '/api/agentes'): Promise<string> {
  const res = await fetch(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { agente?: { id: string }; error?: string };
  if (!res.ok || !data.agente) throw new Error(data.error || 'No se pudo crear el agente');
  return data.agente.id;
}

export function BotonesCrearAgente() {
  const router = useRouter();
  const [modelos, setModelos] = useState(false);
  const [conIa, setConIa] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const archivo = useRef<HTMLInputElement>(null);

  const abrir = (id: string) => router.push(`/agents/${id}`);

  const importar = async (f: File | undefined) => {
    if (!f) return;
    setOcupado(true);
    try {
      const json = JSON.parse(await f.text()) as Record<string, unknown>;
      abrir(await crearAgente({ importado: json }));
      toast.success('Agente importado (apagado)');
    } catch (e) {
      toast.error(e instanceof SyntaxError ? 'El archivo no es un JSON válido' : e instanceof Error ? e.message : 'No se pudo importar');
    } finally {
      setOcupado(false);
      if (archivo.current) archivo.current.value = '';
    }
  };

  return (
    <>
      <input ref={archivo} type="file" accept="application/json,.json" className="hidden" onChange={(e) => void importar(e.target.files?.[0])} />
      <Button variant="outline" onClick={() => archivo.current?.click()} disabled={ocupado}>
        <FileUp className="mr-1 size-4" /> Importar
      </Button>
      <Button variant="outline" onClick={() => setModelos(true)}>
        <LayoutTemplate className="mr-1 size-4" /> Modelos
      </Button>
      <Button variant="outline" onClick={() => setConIa(true)}>
        <Sparkles className="mr-1 size-4" /> Crear con IA
      </Button>

      <Dialog open={modelos} onOpenChange={setModelos}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Modelos listos</DialogTitle>
            <DialogDescription>Elige el estilo del agente. Después puedes ligar un flujo.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {MODELOS.map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={ocupado}
                onClick={async () => {
                  setOcupado(true);
                  try {
                    abrir(await crearAgente({ modelo: m.id }));
                  } catch (e) {
                    toast.error(e instanceof Error ? e.message : 'No se pudo crear');
                    setOcupado(false);
                  }
                }}
                className="border-border hover:border-primary flex w-full items-center gap-3 rounded-xl border p-3 text-left"
              >
                <AvatarAgente avatar={m.agente.avatar_url ?? null} nombre={m.agente.name} className="size-11 text-2xl" />
                <div>
                  <p className="text-sm font-semibold">{m.titulo}</p>
                  <p className="text-muted-foreground text-xs">{m.detalle}</p>
                </div>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <CrearConIa abierto={conIa} onCerrar={() => setConIa(false)} onCreado={abrir} />
    </>
  );
}

function CrearConIa({ abierto, onCerrar, onCreado }: { abierto: boolean; onCerrar: () => void; onCreado: (id: string) => void }) {
  const [interno, setInterno] = useState(true);
  const [usarSitio, setUsarSitio] = useState(false);
  const [sitio, setSitio] = useState('');
  const [flujo, setFlujo] = useState('');
  const [etiqueta, setEtiqueta] = useState('');
  const [extra, setExtra] = useState('');
  const [armando, setArmando] = useState(false);
  const [flujos, setFlujos] = useState<Array<{ id: string; name: string }>>([]);
  const [etiquetas, setEtiquetas] = useState<string[]>([]);

  useEffect(() => {
    if (!abierto) return;
    void (async () => {
      const db = createClient();
      const [{ data: fl }, { data: tg }] = await Promise.all([
        db.from('flows').select('id, name').neq('status', 'archived').order('name'),
        db.from('tags').select('name').order('name'),
      ]);
      setFlujos((fl ?? []) as Array<{ id: string; name: string }>);
      setEtiquetas(((tg ?? []) as Array<{ name: string }>).map((t) => t.name));
    })();
  }, [abierto]);

  const armar = async () => {
    setArmando(true);
    try {
      const id = await crearAgente(
        { interno, sitio: usarSitio ? sitio : '', flujo_id: flujo, etiqueta, extra },
        '/api/agentes/crear-con-ia',
      );
      toast.success('Agente armado (apagado): revísalo y enciéndelo');
      onCreado(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo armar');
      setArmando(false);
    }
  };

  const tarjeta = (activo: boolean, titulo: string, detalle: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className={cn('border-border rounded-xl border p-3 text-left', activo && 'border-primary bg-primary/10')}>
      <p className="text-sm font-medium">{titulo}</p>
      <p className="text-muted-foreground text-xs">{detalle}</p>
    </button>
  );

  return (
    <Dialog open={abierto} onOpenChange={(v) => !v && !armando && onCerrar()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Nuestra inteligencia</DialogTitle>
          <DialogDescription>Arma el agente con lo que ya tienes. Gasta saldo de IA.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-xs font-medium">De dónde viene el conocimiento</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {tarjeta(interno, 'Conocimiento interno', 'El flujo de la oferta y los chats de la cuenta.', () => setInterno(!interno))}
            {tarjeta(usarSitio, 'Link del sitio', 'Cuenta qué vendes. El sitio ayuda.', () => setUsarSitio(!usarSitio))}
          </div>
          {usarSitio && <Input value={sitio} onChange={(e) => setSitio(e.target.value)} placeholder="https://tu-landing.com" />}
          <p className="text-xs font-medium">Lo que ya tienes en la cuenta</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <select className="border-border bg-muted w-full rounded-lg border p-2 text-sm" value={flujo} onChange={(e) => setFlujo(e.target.value)}>
                <option value="">Flujo (opcional)</option>
                {flujos.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <p className="text-muted-foreground mt-1 text-[11px]">Cuando la persona acepte pagar, dispara ese flujo.</p>
            </div>
            <div>
              <Input list="etiquetas-ia" value={etiqueta} onChange={(e) => setEtiqueta(e.target.value)} placeholder="Etiqueta (opcional)" />
              <datalist id="etiquetas-ia">
                {etiquetas.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
              <p className="text-muted-foreground mt-1 text-[11px]">Ej.: pagado. Lee conversaciones recientes de esa etiqueta.</p>
            </div>
          </div>
          <p className="text-xs font-medium">Algo más que necesita saber (opcional)</p>
          <textarea
            className="border-border bg-muted w-full rounded-lg border p-2 text-sm"
            rows={3}
            value={extra}
            onChange={(e) => setExtra(e.target.value)}
            placeholder="Ej.: la CLABE es la misma del flujo, ticket promedio $99, el PDF se entrega al pagar…"
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onCerrar} disabled={armando}>
            Cancelar
          </Button>
          <Button onClick={() => void armar()} disabled={armando}>
            {armando && <Loader2 className="mr-1 size-4 animate-spin" />}
            Armar agente
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

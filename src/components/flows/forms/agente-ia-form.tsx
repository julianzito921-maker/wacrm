'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

/**
 * Bloque «Agente de IA» (nodo final): elige qué agente toma la
 * conversación cuando el flujo termina. Vacío = el agente predeterminado.
 */
export function AgenteIaForm({
  cfg,
  onUpdateConfig,
  ayuda,
}: {
  cfg: { agent_id?: string };
  onUpdateConfig: (patch: Record<string, unknown>) => void;
  ayuda: string;
}) {
  const [agentes, setAgentes] = useState<Array<{ id: string; name: string; is_default: boolean }>>([]);
  useEffect(() => {
    void (async () => {
      const { data } = await createClient()
        .from('ai_agents')
        .select('id, name, is_default')
        .eq('is_active', true)
        .order('created_at', { ascending: true });
      setAgentes((data ?? []) as Array<{ id: string; name: string; is_default: boolean }>);
    })();
  }, []);
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{ayuda}</p>
      <label className="text-xs font-medium">Agente que atiende</label>
      <select
        value={cfg.agent_id ?? ''}
        onChange={(e) => onUpdateConfig({ agent_id: e.target.value || undefined })}
        className="border-border bg-muted w-full rounded-lg border p-2 text-xs"
      >
        <option value="">Agente predeterminado de la cuenta</option>
        {agentes.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
            {a.is_default ? ' (predeterminado)' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}

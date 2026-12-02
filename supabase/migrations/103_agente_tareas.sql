-- ============================================================
-- 103 — Habilidades «El día que el lead diga» (01-dic-2026)
--
-- Cuando el cliente dice una fecha («pago el viernes»), el agente marca
-- [[HABILIDAD:id@AAAA-MM-DD]] y la acción queda programada en la propia
-- conversación. El cron cada minuto ejecuta las que ya vencieron.
--   agente_tareas = [{habilidad_id, agent_id, run_at, creada_at}]
-- ============================================================

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS agente_tareas JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS conversations_agente_tareas_idx
  ON conversations (account_id) WHERE agente_tareas <> '[]'::jsonb;

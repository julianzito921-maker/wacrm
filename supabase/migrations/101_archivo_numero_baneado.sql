-- ============================================================
-- 101 — Archivo de lo que deja un número baneado (01-dic-2026)
--
-- Decisión de Julián: cuando banean un número, su historial NO se
-- borra, se ARCHIVA. Las conversaciones de esa conexión y los contactos
-- que solo hablaron con ella llevan `archived_at`; el dashboard ya no
-- los ve (políticas de lectura), pero siguen en la base para respaldo,
-- remarketing con otro número o para desarchivarlos.
--
-- El servicio (webhooks, crons) usa service_role y sí los ve: si un
-- contacto archivado vuelve a escribir a OTRO número, el webhook le
-- quita `archived_at` y reaparece.
--
-- Desarchivar a mano:
--   UPDATE conversations SET archived_at = NULL WHERE connection_id = '<id>';
--   UPDATE contacts SET archived_at = NULL WHERE id IN (...);
-- ============================================================

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS conversations_archived_idx
  ON conversations (account_id) WHERE archived_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS contacts_archived_idx
  ON contacts (account_id) WHERE archived_at IS NOT NULL;

-- Lectura del dashboard: solo lo no archivado.
DROP POLICY IF EXISTS conversations_select ON conversations;
CREATE POLICY conversations_select ON conversations FOR SELECT
  USING (is_account_member(account_id) AND archived_at IS NULL);

DROP POLICY IF EXISTS contacts_select ON contacts;
CREATE POLICY contacts_select ON contacts FOR SELECT
  USING (is_account_member(account_id) AND archived_at IS NULL);

-- ============================================================
-- 102 — Agentes de IA tipo Leona (01-dic-2026)
--
-- Varios agentes por cuenta (antes había uno solo en ai_configs). Cada
-- agente guarda lo de las pestañas del editor de Leona:
--   instrucciones  {funcion, que_hace, objetivo, cliente, estilo,
--                   ejemplos[3], reglas, nunca_hablar, emojis, prompt}
--   habilidades    [{id, situacion, accion, cuando, flujo_id, etiqueta,
--                    campo, respuesta, activa}]
--   seguimientos   [{id, esperar, unidad, dias[], desde, hasta, modo,
--                    flujo_id}]            (hasta 5)
--   conocimiento   texto libre que el agente sabe
--   campos         [{id, descripcion, campo, activo}]  (lo que anota)
--   archivos       [{clave, nombre, url, tipo}]        (lo que manda)
--   configuracion  {buffer_segundos, partir, oir_audio, ver_imagen,
--                   solo_horario, parar_con_humano, parar_sin_avance,
--                   max_sin_avance, firmar, motor, sin_tokens{...}}
--
-- La clave y el proveedor siguen en ai_configs (una por cuenta). La
-- conversación guarda qué agente la atiende (`ai_agent_id`): lo pone el
-- bloque «Agente de IA» del flujo o, si no, el agente predeterminado.
-- ============================================================

CREATE TABLE IF NOT EXISTS ai_agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Agente',
  avatar_url TEXT,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  instrucciones JSONB NOT NULL DEFAULT '{}'::jsonb,
  habilidades JSONB NOT NULL DEFAULT '[]'::jsonb,
  seguimientos JSONB NOT NULL DEFAULT '[]'::jsonb,
  conocimiento TEXT NOT NULL DEFAULT '',
  campos JSONB NOT NULL DEFAULT '[]'::jsonb,
  archivos JSONB NOT NULL DEFAULT '[]'::jsonb,
  configuracion JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_agents_account_idx ON ai_agents (account_id);
-- Un solo agente predeterminado por cuenta.
CREATE UNIQUE INDEX IF NOT EXISTS ai_agents_un_predeterminado
  ON ai_agents (account_id) WHERE is_default;

DROP TRIGGER IF EXISTS set_updated_at ON ai_agents;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON ai_agents
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE ai_agents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_agents_select ON ai_agents;
CREATE POLICY ai_agents_select ON ai_agents FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS ai_agents_insert ON ai_agents;
CREATE POLICY ai_agents_insert ON ai_agents FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS ai_agents_update ON ai_agents;
CREATE POLICY ai_agents_update ON ai_agents FOR UPDATE
  USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS ai_agents_delete ON ai_agents;
CREATE POLICY ai_agents_delete ON ai_agents FOR DELETE
  USING (is_account_member(account_id, 'admin'));

-- Qué agente atiende la conversación y en qué follow-up va.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS ai_agent_id UUID REFERENCES ai_agents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS agente_seguimiento INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS agente_seguimiento_at TIMESTAMPTZ,
  -- «Parar después de respuestas sin avance»: respuestas seguidas sin
  -- habilidad ni dato nuevo. Se reinicia cuando hay avance.
  ADD COLUMN IF NOT EXISTS agente_sin_avance INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS conversations_ai_agent_idx
  ON conversations (ai_agent_id) WHERE ai_agent_id IS NOT NULL;

-- redeem_invitation revisa TODAS las tablas de la cuenta antes de borrar
-- la cuenta vieja de quien acepta una invitación: se suma ai_agents.
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM product_catalog WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM media_understanding WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM outbound_message_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM outbound_message_queue WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM messaging_alerts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM payment_details WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversation_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM payment_receipts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tracking_pixels WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tracking_links WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tracking_clicks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_attribution WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM mcp_credentials WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM sales WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ad_spend WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_connections WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_distributor_assignments WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_distributor_state WHERE account_id = v_old_account_id
    -- 095: bloques finales del Flow Builder.
    UNION ALL SELECT 1 FROM departments WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_payment_sessions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM payment_gateway_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM payment_webhook_events WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_call_sessions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_calling_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_media_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_credentials WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM account_integrations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM account_variables WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_attribution_islas WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_agents WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;

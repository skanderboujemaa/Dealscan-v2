-- DealScan V1 — contrôle de session active + enregistrement atomique de la lecture d'un ticket
-- (lecture, lignes, surveillances, statut du ticket).
-- Base V1 jetable uniquement. Rollback : db/v1/rollback/0004_v1_receipt_analysis.sql.
-- Le serveur calcule (enseigne par alias, SKU, délai CA V4) ; cette fonction écrit tout ou rien.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.online_price_readings') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0003_v1_online_prices.sql.'; END IF;
  IF to_regprocedure('public.v1_save_receipt_analysis(uuid,jsonb)') IS NOT NULL OR to_regprocedure('public.receipt_session_active()') IS NOT NULL THEN RAISE EXCEPTION 'DealScan V1 : 0004 déjà appliquée.'; END IF;
END $$;

-- Session active (même contrôle que l'ancien moteur, utilisé par le middleware d'authentification du serveur) :
-- un jeton signé dont la session a été révoquée est refusé avant toute fonction serveur.
CREATE FUNCTION public.receipt_session_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id::text = (auth.jwt()->>'session_id') AND s.user_id = auth.uid()
    AND (s.not_after IS NULL OR s.not_after > now()))
$$;
REVOKE ALL ON FUNCTION public.receipt_session_active() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receipt_session_active() TO authenticated, service_role;

-- p_payload : { provider, model, extracted, normalized, status, failure_code, merchant_id, merchant_name_raw, store_ref,
--               purchase_date, total_cents, currency, items: [{ line_number, raw_description, sku, quantity,
--               unit_price_cents, total_price_cents, watch: { policy_id, deadline } | null }] }
-- Retourne 'saved', 'already_analyzed' ou 'unknown_receipt'.
CREATE FUNCTION public.v1_save_receipt_analysis(p_receipt uuid, p_payload jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.receipts;
  aid uuid;
  it jsonb;
  iid uuid;
BEGIN
  SELECT * INTO r FROM public.receipts WHERE id = p_receipt FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_receipt'; END IF;
  IF r.status <> 'pending_analysis' OR EXISTS (SELECT 1 FROM public.receipt_analyses WHERE receipt_id = r.id) THEN
    RETURN 'already_analyzed';
  END IF;
  IF p_payload->>'status' NOT IN ('completed', 'needs_review', 'failed') THEN RAISE EXCEPTION 'invalid status'; END IF;

  INSERT INTO public.receipt_analyses (receipt_id, user_id, provider, model, extracted, normalized)
  VALUES (r.id, r.user_id, p_payload->>'provider', p_payload->>'model', coalesce(p_payload->'extracted', '{}'), p_payload->'normalized')
  RETURNING id INTO aid;

  FOR it IN SELECT * FROM jsonb_array_elements(coalesce(p_payload->'items', '[]')) LOOP
    INSERT INTO public.receipt_items (receipt_id, analysis_id, user_id, line_number, raw_description, sku, quantity,
      unit_price_cents, total_price_cents)
    VALUES (r.id, aid, r.user_id, (it->>'line_number')::integer, it->>'raw_description', nullif(it->>'sku', ''),
      (it->>'quantity')::numeric, (it->>'unit_price_cents')::integer, (it->>'total_price_cents')::integer)
    RETURNING id INTO iid;
    IF jsonb_typeof(it->'watch') = 'object' THEN
      IF (p_payload->>'merchant_id') IS NULL OR (p_payload->>'purchase_date') IS NULL THEN RAISE EXCEPTION 'watch without merchant or date'; END IF;
      INSERT INTO public.watches (user_id, receipt_item_id, merchant_id, policy_id, purchase_date, paid_unit_cents, quantity, deadline)
      VALUES (r.user_id, iid, (p_payload->>'merchant_id')::uuid, nullif(it->'watch'->>'policy_id', '')::uuid,
        (p_payload->>'purchase_date')::date, (it->>'unit_price_cents')::integer, (it->>'quantity')::numeric,
        nullif(it->'watch'->>'deadline', '')::date);
    END IF;
  END LOOP;

  UPDATE public.receipts SET
    status = p_payload->>'status',
    failure_code = p_payload->>'failure_code',
    merchant_id = nullif(p_payload->>'merchant_id', '')::uuid,
    merchant_name_raw = p_payload->>'merchant_name_raw',
    store_ref = p_payload->>'store_ref',
    purchase_date = nullif(p_payload->>'purchase_date', '')::date,
    original_purchase_date = nullif(p_payload->>'purchase_date', '')::date,
    total_cents = (p_payload->>'total_cents')::integer,
    currency = coalesce(p_payload->>'currency', 'CAD'),
    attempts = attempts + 1,
    updated_at = now()
  WHERE id = r.id;

  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
  VALUES (r.user_id, 'receipt.analyzed', 'receipt', r.id,
    jsonb_build_object('provider', p_payload->>'provider', 'status', p_payload->>'status',
      'items', jsonb_array_length(coalesce(p_payload->'items', '[]')),
      'watches', (SELECT count(*) FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.analysis_id = aid)));
  RETURN 'saved';
END $$;

REVOKE ALL ON FUNCTION public.v1_save_receipt_analysis(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_save_receipt_analysis(uuid, jsonb) TO service_role;

COMMIT;

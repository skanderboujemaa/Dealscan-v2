-- Rollback de db/v1/migrations/0010_v1_ocr_checks.sql (base V1 jetable uniquement).
-- Remet v1_save_receipt_analysis de 0004 et v1_export_user de 0009 ; retire les contrôles et les compteurs de jetons ;
-- remet le plafond global quotidien à 0 (lecture OCR fermée).
BEGIN;
DROP FUNCTION IF EXISTS public.v1_correct_receipt_check(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.v1_save_receipt_analysis(uuid, jsonb);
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

CREATE OR REPLACE FUNCTION public.v1_export_user(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'format', 'dealscan-v1-export',
    'exported_at', now(),
    'profile', (SELECT to_jsonb(p) FROM public.profiles p WHERE p.id = p_user),
    'receipts', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.receipts x WHERE x.user_id = p_user), '[]'),
    'receipt_analyses', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.receipt_analyses x WHERE x.user_id = p_user), '[]'),
    'receipt_items', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.receipt_id, x.line_number) FROM public.receipt_items x WHERE x.user_id = p_user), '[]'),
    'watches', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.watches x WHERE x.user_id = p_user), '[]'),
    'price_checks', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.price_checks x WHERE x.user_id = p_user), '[]'),
    'opportunities', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.assessed_at) FROM public.opportunities x WHERE x.user_id = p_user), '[]'),
    'refund_declarations', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.declared_at) FROM public.refund_declarations x WHERE x.user_id = p_user), '[]'),
    'protection_events', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.protection_events x WHERE x.user_id = p_user), '[]'),
    'protection_rewards', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.protection_rewards x WHERE x.user_id = p_user), '[]'),
    'notifications', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.notifications x WHERE x.user_id = p_user), '[]'),
    'ocr_usage', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.day) FROM public.ocr_usage x WHERE x.user_id = p_user), '[]'),
    'audit_log', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.audit_log x WHERE x.actor_id = p_user), '[]'))
  WHERE p_user IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.v1_export_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_export_user(uuid) TO service_role;

DROP TABLE IF EXISTS public.receipt_checks;
ALTER TABLE public.receipt_analyses DROP COLUMN IF EXISTS input_tokens, DROP COLUMN IF EXISTS output_tokens;
ALTER TABLE public.ocr_usage DROP COLUMN IF EXISTS input_tokens, DROP COLUMN IF EXISTS output_tokens;
ALTER TABLE public.v1_settings ALTER COLUMN ocr_global_daily_limit SET DEFAULT 0;
UPDATE public.v1_settings SET ocr_global_daily_limit = 0, updated_at = now();
COMMIT;

-- DealScan V1 — 0010 : OCR prêt pour un vrai test (AUCUN appel réel ici).
-- - receipt_checks : contrôles échoués après lecture (enseigne, date, total, SKU) ; l'utilisateur corrige UN champ à la fois.
-- - jetons OCR comptés par lecture et par jour (coût par ticket au futur test réel) ;
-- - plafond global quotidien de lectures OCR : 1 par défaut (v1_settings.ocr_global_daily_limit) ;
-- - v1_save_receipt_analysis enregistre aussi les contrôles et les jetons ; v1_correct_receipt_check corrige un champ signalé.
-- Base V1 jetable uniquement. Rollback : db/v1/rollback/0010_v1_ocr_checks.sql.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.v1_choose_protect(uuid,uuid,text)') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0001 à 0009.'; END IF;
  IF to_regclass('public.receipt_checks') IS NOT NULL THEN RAISE EXCEPTION 'DealScan V1 : 0010 déjà appliquée.'; END IF;
END $$;

-- 1. Contrôles après lecture. read_value = valeur lue (jamais réutilisée telle quelle) ; resolved_at = corrigé par l'utilisateur.
CREATE TABLE public.receipt_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id uuid REFERENCES public.receipt_items(id) ON DELETE CASCADE,
  field text NOT NULL CHECK (field IN ('merchant', 'purchase_date', 'total', 'sku')),
  code text NOT NULL CHECK (code IN ('merchant_unknown', 'merchant_ambiguous', 'date_unreadable', 'date_future', 'date_too_old',
    'total_unreadable', 'total_mismatch', 'sku_unreadable', 'sku_format')),
  read_value text CHECK (length(read_value) <= 200),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((field = 'sku') = (item_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (receipt_id, field, item_id)
);
CREATE INDEX receipt_checks_open ON public.receipt_checks (receipt_id) WHERE resolved_at IS NULL;
ALTER TABLE public.receipt_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.receipt_checks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.receipt_checks TO service_role;
GRANT SELECT ON public.receipt_checks TO authenticated;
CREATE POLICY receipt_checks_own_select ON public.receipt_checks FOR SELECT TO authenticated USING (user_id = auth.uid());

-- 2. Jetons : par lecture (null = inconnu, ex. lecture simulée sans jetons) et cumulés par jour.
ALTER TABLE public.receipt_analyses
  ADD COLUMN input_tokens integer CHECK (input_tokens >= 0),
  ADD COLUMN output_tokens integer CHECK (output_tokens >= 0);
ALTER TABLE public.ocr_usage
  ADD COLUMN input_tokens bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  ADD COLUMN output_tokens bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0);

-- 3. Plafond global quotidien du futur test réel : 1 lecture par jour par défaut (0 avant 0010 = fermé).
ALTER TABLE public.v1_settings ALTER COLUMN ocr_global_daily_limit SET DEFAULT 1;
UPDATE public.v1_settings SET ocr_global_daily_limit = 1, updated_at = now() WHERE ocr_global_daily_limit = 0;

-- 4. Enregistrement de la lecture : identique à 0004, plus les contrôles (payload.checks) et les jetons (payload.usage).
--    0010 : contrôles et jetons.
CREATE OR REPLACE FUNCTION public.v1_save_receipt_analysis(p_receipt uuid, p_payload jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.receipts;
  aid uuid;
  it jsonb;
  iid uuid;
  ck jsonb;
  tin integer := nullif(p_payload->'usage'->>'input_tokens', '')::integer;
  tout integer := nullif(p_payload->'usage'->>'output_tokens', '')::integer;
BEGIN
  SELECT * INTO r FROM public.receipts WHERE id = p_receipt FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_receipt'; END IF;
  IF r.status <> 'pending_analysis' OR EXISTS (SELECT 1 FROM public.receipt_analyses WHERE receipt_id = r.id) THEN
    RETURN 'already_analyzed';
  END IF;
  IF p_payload->>'status' NOT IN ('completed', 'needs_review', 'failed') THEN RAISE EXCEPTION 'invalid status'; END IF;
  IF jsonb_array_length(coalesce(p_payload->'checks', '[]')) > 0 AND p_payload->>'status' = 'completed' THEN
    RAISE EXCEPTION 'checks pending: receipt cannot be completed';
  END IF;

  INSERT INTO public.receipt_analyses (receipt_id, user_id, provider, model, extracted, normalized, input_tokens, output_tokens)
  VALUES (r.id, r.user_id, p_payload->>'provider', p_payload->>'model', coalesce(p_payload->'extracted', '{}'), p_payload->'normalized', tin, tout)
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

  FOR ck IN SELECT * FROM jsonb_array_elements(coalesce(p_payload->'checks', '[]')) LOOP
    INSERT INTO public.receipt_checks (receipt_id, user_id, item_id, field, code, read_value)
    VALUES (r.id, r.user_id,
      CASE WHEN ck->>'field' = 'sku' THEN
        (SELECT i.id FROM public.receipt_items i WHERE i.analysis_id = aid AND i.line_number = (ck->>'line_number')::integer) END,
      ck->>'field', ck->>'code', left(ck->>'read_value', 200));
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

  IF tin IS NOT NULL OR tout IS NOT NULL THEN
    INSERT INTO public.ocr_usage (user_id, day, calls, input_tokens, output_tokens)
    VALUES (r.user_id, (now() AT TIME ZONE 'America/Toronto')::date, 0, coalesce(tin, 0), coalesce(tout, 0))
    ON CONFLICT (user_id, day) DO UPDATE SET input_tokens = public.ocr_usage.input_tokens + EXCLUDED.input_tokens,
      output_tokens = public.ocr_usage.output_tokens + EXCLUDED.output_tokens;
  END IF;

  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
  VALUES (r.user_id, 'receipt.analyzed', 'receipt', r.id,
    jsonb_build_object('provider', p_payload->>'provider', 'status', p_payload->>'status',
      'items', jsonb_array_length(coalesce(p_payload->'items', '[]')),
      'checks', jsonb_array_length(coalesce(p_payload->'checks', '[]')),
      'watches', (SELECT count(*) FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.analysis_id = aid)));
  RETURN 'saved';
END $$;

-- 5. Correction d'UN champ signalé. Le serveur valide la valeur et calcule le plan (surveillances, statut) ;
--    cette fonction applique tout ou rien. p_payload : { value, plan: { status, failure_code, watches: [{ item_id, policy_id, deadline }] } }.
--    Retourne 'saved', 'already_resolved' ou 'unknown_check'.
CREATE FUNCTION public.v1_correct_receipt_check(p_user uuid, p_check uuid, p_payload jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.receipt_checks;
  r public.receipts;
  v text := p_payload->>'value';
  w jsonb;
  i public.receipt_items;
  open_left integer;
BEGIN
  SELECT * INTO c FROM public.receipt_checks WHERE id = p_check AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_check'; END IF;
  IF c.resolved_at IS NOT NULL THEN RETURN 'already_resolved'; END IF;
  SELECT * INTO r FROM public.receipts WHERE id = c.receipt_id FOR UPDATE;
  IF v IS NULL OR v = '' THEN RAISE EXCEPTION 'value required'; END IF;

  IF c.field = 'merchant' THEN
    IF NOT EXISTS (SELECT 1 FROM public.merchants m WHERE m.id = v::uuid) THEN RAISE EXCEPTION 'unknown merchant'; END IF;
    UPDATE public.receipts SET merchant_id = v::uuid WHERE id = r.id;
  ELSIF c.field = 'purchase_date' THEN
    UPDATE public.receipts SET purchase_date = v::date WHERE id = r.id;
  ELSIF c.field = 'total' THEN
    UPDATE public.receipts SET total_cents = v::integer WHERE id = r.id;
  ELSE
    UPDATE public.receipt_items SET sku = v,
      original_values = coalesce(original_values, '{}'::jsonb) || jsonb_build_object('sku', c.read_value)
    WHERE id = c.item_id;
  END IF;
  UPDATE public.receipt_checks SET resolved_at = now() WHERE id = c.id;
  SELECT * INTO r FROM public.receipts WHERE id = c.receipt_id;

  -- Surveillances recalculées par le serveur : créées si absentes, sinon date et délai mis à jour (surveillance active).
  FOR w IN SELECT * FROM jsonb_array_elements(coalesce(p_payload->'plan'->'watches', '[]')) LOOP
    SELECT * INTO i FROM public.receipt_items WHERE id = (w->>'item_id')::uuid AND receipt_id = r.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'item not on receipt'; END IF;
    IF r.merchant_id IS NULL OR r.purchase_date IS NULL OR i.sku IS NULL OR coalesce(i.unit_price_cents, 0) <= 0 THEN
      RAISE EXCEPTION 'watch without merchant, date, sku or price';
    END IF;
    IF EXISTS (SELECT 1 FROM public.receipt_checks x WHERE x.receipt_id = r.id AND x.resolved_at IS NULL
               AND (x.field IN ('merchant', 'purchase_date') OR x.item_id = i.id)) THEN
      RAISE EXCEPTION 'watch on a field still to verify';
    END IF;
    INSERT INTO public.watches (user_id, receipt_item_id, merchant_id, policy_id, purchase_date, paid_unit_cents, quantity, deadline)
    VALUES (r.user_id, i.id, r.merchant_id, nullif(w->>'policy_id', '')::uuid, r.purchase_date, i.unit_price_cents, i.quantity,
      nullif(w->>'deadline', '')::date)
    ON CONFLICT (receipt_item_id) DO UPDATE SET merchant_id = EXCLUDED.merchant_id, policy_id = EXCLUDED.policy_id,
      purchase_date = EXCLUDED.purchase_date, deadline = EXCLUDED.deadline
      WHERE public.watches.status = 'active';
  END LOOP;

  SELECT count(*) INTO open_left FROM public.receipt_checks WHERE receipt_id = r.id AND resolved_at IS NULL;
  UPDATE public.receipts SET
    status = CASE WHEN open_left > 0 THEN 'needs_review' ELSE p_payload->'plan'->>'status' END,
    failure_code = CASE WHEN open_left > 0 THEN 'checks_pending' ELSE p_payload->'plan'->>'failure_code' END,
    updated_at = now()
  WHERE id = r.id;
  IF (SELECT status FROM public.receipts WHERE id = r.id) NOT IN ('completed', 'needs_review') THEN RAISE EXCEPTION 'invalid status'; END IF;

  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
  VALUES (p_user, 'receipt.check_resolved', 'receipt', r.id, jsonb_build_object('field', c.field, 'code', c.code, 'open_left', open_left));
  RETURN 'saved';
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['v1_save_receipt_analysis(uuid,jsonb)', 'v1_correct_receipt_check(uuid,uuid,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- 6. Loi 25 : l'export contient aussi les contrôles (0010).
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
    'receipt_checks', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.receipt_checks x WHERE x.user_id = p_user), '[]'),
    'protection_rewards', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.protection_rewards x WHERE x.user_id = p_user), '[]'),
    'notifications', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.notifications x WHERE x.user_id = p_user), '[]'),
    'ocr_usage', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.day) FROM public.ocr_usage x WHERE x.user_id = p_user), '[]'),
    'audit_log', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.audit_log x WHERE x.actor_id = p_user), '[]'))
  WHERE p_user IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.v1_export_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_export_user(uuid) TO service_role;

COMMIT;

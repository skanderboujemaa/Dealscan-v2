DO $mig$
DECLARE f text; d text; n text;
BEGIN
 FOREACH f IN ARRAY ARRAY['ds_walmart_prepare','pe22_task_authorized'] LOOP
  SELECT pg_get_functiondef(p.oid) INTO STRICT d FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='public' AND p.proname=f;
  n:=replace(d,'fetched_at BETWEEN now()-interval ''36 hours'' AND now()','fetched_at<=now()');
  IF n=d THEN RAISE EXCEPTION 'fragment absent: %',f; END IF;
  EXECUTE n;
 END LOOP;
END $mig$;

CREATE FUNCTION public.ds_match_reading(p_task uuid,p_attempt integer,p_confirmed boolean,p_reasons jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE t public.price_collection_tasks%ROWTYPE; n integer;
BEGIN
 IF p_task IS NULL OR p_attempt IS NULL OR p_confirmed IS NULL THEN RETURN 'refused'; END IF;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task FOR UPDATE;
 IF NOT FOUND OR t.attempts<>p_attempt OR t.status<>'done' OR t.outcome IS DISTINCT FROM 'billing_settled'
  OR NOT EXISTS(SELECT 1 FROM public.pe22_dispatches d WHERE d.task_id=p_task AND d.attempt=p_attempt AND d.state='settled' AND d.charged IS NOT NULL AND d.charged<=d.reserved)
  OR NOT EXISTS(SELECT 1 FROM public.launch_dispatch_context s WHERE s.task_id=p_task AND s.attempt=p_attempt AND s.dispatched_at>clock_timestamp()-interval '10 minutes')
 THEN RETURN 'not_settled'; END IF;
 IF p_confirmed THEN
  UPDATE public.product_source_lookups SET fetched_at=clock_timestamp()
   WHERE source=t.provider AND gtin='match:'||t.gtin AND found AND payload->>'status'='confirmed' AND payload->>'item_id'=t.item_id;
  GET DIAGNOSTICS n=ROW_COUNT;
  IF n=0 THEN RETURN 'no_match'; END IF;
  UPDATE public.merchant_product_matches SET verified_at=clock_timestamp(),updated_at=clock_timestamp()
   WHERE provider=t.provider AND gtin=t.gtin AND merchant_ref=t.item_id AND status='verified';
  RETURN 'renewed';
 END IF;
 UPDATE public.product_source_lookups
  SET payload=payload||jsonb_build_object('status','requalify','requalify_reasons',CASE WHEN jsonb_typeof(p_reasons)='array' THEN p_reasons ELSE '[]'::jsonb END,'requalify_at',clock_timestamp())
  WHERE source=t.provider AND gtin='match:'||t.gtin AND found AND payload->>'status'='confirmed' AND payload->>'item_id'=t.item_id;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n=0 THEN RETURN 'no_match'; END IF;
 UPDATE public.merchant_product_matches SET status='invalidated',updated_at=clock_timestamp(),evidence=evidence||jsonb_build_object('requalify',true)
  WHERE provider=t.provider AND gtin=t.gtin AND merchant_ref=t.item_id AND status='verified';
 RETURN 'requalify';
END $fn$;
REVOKE ALL ON FUNCTION public.ds_match_reading(uuid,integer,boolean,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ds_match_reading(uuid,integer,boolean,jsonb) TO service_role;

DROP POLICY IF EXISTS "contexts read" ON public.price_contexts;
REVOKE SELECT ON public.price_contexts FROM anon, authenticated;
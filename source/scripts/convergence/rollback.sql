CREATE OR REPLACE FUNCTION public.ds_ident_exhaust(p_attempt uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 UPDATE public.ds_ident_attempt a SET state='exhausted'
 WHERE a.id=p_attempt AND a.state='settled' AND a.actual_credits IS NOT NULL AND (
  (a.operation='detail' AND a.result->>'status' IN ('unconfirmed','provider_failure','wrong_market'))
  OR (a.operation='search' AND a.result->>'status'='candidates' AND jsonb_typeof(a.result->'candidates')='array'
      AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt d WHERE d.grant_id=a.grant_id AND d.operation='detail' AND d.state NOT IN ('released','exhausted'))));
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
END $$;

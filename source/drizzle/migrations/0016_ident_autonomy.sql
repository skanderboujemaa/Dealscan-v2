DO $m$
DECLARE frags text[][] := ARRAY[
  ARRAY[$f$public.ds_ident_reserve_quota(uuid,uuid,text)$f$,$a$IF cfg.collection_enabled OR (cfg.collection_quota_id IS NOT NULL$a$,$b$IF (cfg.collection_quota_id IS NOT NULL$b$],
  ARRAY[$f$public.pe22_dispatch(uuid,text,integer)$f$,$a$IF EXISTS(SELECT 1 FROM public.ds_ident_grant g WHERE g.provider='bluecart' AND g.enabled AND g.expires_at>now()) OR EXISTS(SELECT 1 FROM public.ds_ident_attempt a JOIN$a$,$b$IF EXISTS(SELECT 1 FROM public.ds_ident_attempt a JOIN$b$]
 ];
 def text; i integer;
BEGIN
 FOR i IN 1..array_length(frags,1) LOOP
  def := pg_get_functiondef(frags[i][1]::regprocedure);
  IF (length(def)-length(replace(def,frags[i][2],'')))/length(frags[i][2])<>1 THEN RAISE EXCEPTION 'fragment introuvable ou ambigu dans % : %',frags[i][1],frags[i][2]; END IF;
  EXECUTE replace(def,frags[i][2],frags[i][3]);
 END LOOP;
END $m$;

CREATE FUNCTION public.ds_ident_auto_grant(p_item uuid, p_expected text, p_store text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE b public.pe33_budget%ROWTYPE; cfg public.launch_pilot_control%ROWTYPE; q public.ds_ident_quota%ROWTYPE; i record; ex text; pid uuid; ref text;
BEGIN
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT it.id,it.user_id,it.product_id,it.product_alias_id,it.upc,it.merchant_reference,r.merchant_id INTO i
  FROM public.receipt_items it JOIN public.receipts r ON r.id=it.receipt_id AND r.user_id=it.user_id
  JOIN public.merchants m ON m.id=r.merchant_id JOIN public.receipt_analyses an ON an.id=it.analysis_id AND an.is_current
  WHERE it.id=p_item AND it.line_kind='product' AND m.official_domain='walmart.ca' AND r.duplicate_of_id IS NULL
   AND EXISTS(SELECT 1 FROM public.monitoring_quota_periods mp WHERE mp.user_id=r.user_id AND clock_timestamp()>=mp.starts_at AND clock_timestamp()<mp.ends_at);
 IF NOT FOUND THEN RETURN 'not_eligible'; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_grant g WHERE g.item_id=p_item AND g.provider='bluecart') THEN RETURN 'already_processed'; END IF;
 IF i.product_id IS NOT NULL THEN
  pid:=i.product_id;
  SELECT lpad(p.gtin,14,'0') INTO ex FROM public.products p WHERE p.id=pid;
  IF EXISTS(SELECT 1 FROM public.merchant_product_matches mm WHERE mm.product_id=pid AND mm.merchant_id=i.merchant_id AND mm.provider='bluecart_walmart_ca' AND mm.status='verified') THEN RETURN 'already_matched'; END IF;
 ELSE
  ex:=p_expected;
  IF ex IS NULL OR ex !~ '^[0-9]{14}$' OR NOT EXISTS(SELECT 1 FROM public.product_aliases a WHERE a.id=i.product_alias_id AND jsonb_typeof(a.evidence->'triedGtins')='array' AND a.evidence->'triedGtins' ? right(ex,13)) THEN RETURN 'no_barcode_hypothesis'; END IF;
 END IF;
 IF ex IS NULL OR ex !~ '^[0-9]{14}$' THEN RETURN 'no_barcode_hypothesis'; END IF;
 IF p_store IS NULL OR p_store !~ '^[0-9]{1,30}$' THEN RETURN 'store_unknown'; END IF;
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton;
 IF NOT FOUND OR NOT cfg.enabled OR NOT b.enabled OR b.cap<>0 OR b.committed<>0 OR nullif(btrim(cfg.collection_free_evidence),'') IS NULL
  OR NOT EXISTS(SELECT 1 FROM public.pe33_rates WHERE provider='bluecart_walmart_ca' AND cad_per_credit=0) THEN RETURN 'budget_closed'; END IF;
 SELECT * INTO q FROM public.ds_ident_quota WHERE id=cfg.collection_quota_id FOR UPDATE;
 IF NOT FOUND OR NOT q.enabled OR q.provider<>'bluecart' OR clock_timestamp()<q.starts_at OR clock_timestamp()>=q.ends_at THEN RETURN 'no_envelope'; END IF;
 IF q.used>=q.credit_cap THEN RETURN 'envelope_full'; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_grant g WHERE g.provider='bluecart' AND g.expected_gtin=ex AND g.quota_id=q.id) THEN RETURN 'duplicate'; END IF;
 ref:=coalesce(substring(coalesce(i.upc,i.merchant_reference) from '^[0-9]{8,14}$'),right(ex,12));
 INSERT INTO public.ds_ident_grant(item_id,user_id,reference,provider,expires_at,enabled,evidence_ref,rate_cad,credit_cap,call_cap,search_cost,detail_cost,quota_id,expected_gtin,store_id,purpose,product_id)
 VALUES(p_item,i.user_id,ref,'bluecart',q.ends_at,true,'Autorisation automatique dans l''enveloppe approuvée '||q.account_ref,0,3,2,1,1,q.id,ex,p_store,CASE WHEN pid IS NULL THEN 'identify' ELSE 'merchant_match' END,pid);
 RETURN 'granted';
END $$;

CREATE FUNCTION public.ds_ident_close_grant(p_item uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 UPDATE public.ds_ident_grant g SET enabled=false WHERE g.item_id=p_item AND g.provider='bluecart' AND g.enabled
  AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt a WHERE a.grant_id=g.id AND a.state IN ('reserved','uncertain'));
 RETURN FOUND;
END $$;

CREATE FUNCTION public.wake_ident() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE cfg public.launch_pilot_control%ROWTYPE; base text; tok uuid;
BEGIN
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton;
 IF NOT FOUND OR NOT cfg.enabled OR NOT EXISTS(SELECT 1 FROM public.ds_ident_quota q WHERE q.id=cfg.collection_quota_id AND q.enabled AND q.provider='bluecart' AND clock_timestamp()>=q.starts_at AND clock_timestamp()<q.ends_at AND q.used<q.credit_cap) THEN RETURN 0; END IF;
 SELECT details->>'origin' INTO base FROM public.engine_controls WHERE engine_key='launch_collection';
 IF base IS NULL OR base !~ '^https://[a-z0-9-]+\.lovable\.app$' THEN RETURN 0; END IF;
 INSERT INTO public.job_wakeups DEFAULT VALUES RETURNING token INTO tok;
 PERFORM net.http_post(url:=base||'/api/public/jobs/identify-pilot',body:=jsonb_build_object('token',tok,'task','ident_auto'),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=120000);
 RETURN 1;
END $$;

REVOKE ALL ON FUNCTION public.ds_ident_auto_grant(uuid,text,text), public.ds_ident_close_grant(uuid), public.wake_ident() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ds_ident_auto_grant(uuid,text,text), public.ds_ident_close_grant(uuid), public.wake_ident() TO service_role;
-- Retour arrière de 0020 (répartition dynamique de l'enveloppe). Non destructif : relevés, réservations et journaux conservés. Aucun code serveur à changer.
DO $$
DECLARE r record; d text; n text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('pe22_dispatch','IF q.used>=q.credit_cap THEN RETURN false; END IF;','IF (SELECT count(*) FROM public.pe22_dispatches WHERE shared_quota_id=q.id)>=cfg.collection_max_calls THEN RETURN false; END IF;'),
  ('ds_ident_reserve_quota_before_collection','IF q.used::bigint+c+public.ds_collection_reserved(q.id)>q.credit_cap THEN RETURN NULL; END IF;','IF q.used::bigint+c>q.credit_cap THEN RETURN NULL; END IF;'),
  ('ds_walmart_prepare','IF NOT EXISTS(SELECT 1 FROM public.ds_ident_quota eq WHERE eq.id=cfg.collection_quota_id AND eq.enabled AND clock_timestamp()>=eq.starts_at AND clock_timestamp()<eq.ends_at AND eq.used<eq.credit_cap) THEN RETURN jsonb_build_object(''status'',''envelope_full''); END IF;
 cycle_date:=','cycle_date:='),
  ('ds_walmart_prepare','AND ma.authorized_at>=coalesce((SELECT nullif(e.details->>''authorized_since'','''')::timestamptz FROM public.engine_controls e WHERE e.engine_key=''launch_collection''),''-infinity''::timestamptz)
   AND NOT EXISTS(SELECT 1 FROM public.price_collection_tasks x','AND NOT EXISTS(SELECT 1 FROM public.price_collection_tasks x')
 ) AS v(fn,old,new) LOOP
  SELECT pg_get_functiondef(p.oid) INTO STRICT d FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='public' AND p.proname=r.fn;
  n:=replace(d,r.old,r.new);
  IF n=d THEN RAISE EXCEPTION 'fragment absent: %',r.fn; END IF;
  EXECUTE n;
 END LOOP;
END $$;
DROP FUNCTION IF EXISTS public.ds_collection_reserved(uuid);
UPDATE public.launch_pilot_control SET collection_max_calls=least(collection_max_calls,5) WHERE singleton;
ALTER TABLE public.launch_pilot_control DROP CONSTRAINT launch_pilot_control_collection_max_calls_check;
ALTER TABLE public.launch_pilot_control ADD CONSTRAINT launch_pilot_control_collection_max_calls_check CHECK (collection_max_calls>=0 AND collection_max_calls<=5);
UPDATE public.engine_controls SET details=details-'authorized_since' WHERE engine_key='launch_collection';

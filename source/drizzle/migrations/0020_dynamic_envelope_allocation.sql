ALTER TABLE public.launch_pilot_control DROP CONSTRAINT launch_pilot_control_collection_max_calls_check;
ALTER TABLE public.launch_pilot_control ADD CONSTRAINT launch_pilot_control_collection_max_calls_check CHECK (collection_max_calls>=0);
COMMENT ON COLUMN public.launch_pilot_control.collection_max_calls IS 'Interrupteur des relevés : 0 = fermés. Le nombre de relevés est borné par l''enveloppe globale (ds_ident_quota), plus par ce champ.';

-- Requêtes gardées pour les relevés : une par contexte observé d'un produit surveillable (correspondance vérifiée, surveillance ouverte)
-- dont le relevé du cycle n'a pas encore été envoyé. Zéro pour toute enveloppe qui n'est pas celle des relevés.
CREATE FUNCTION public.ds_collection_reserved(p_quota uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM public.launch_pilot_control c WHERE c.singleton AND c.enabled AND c.collection_enabled AND c.collection_max_calls>0 AND c.collection_quota_id=p_quota AND c.collection_expires_at>clock_timestamp())
 THEN (SELECT count(DISTINCT ol.observation_context_id)::integer
  FROM public.price_watches pw
  JOIN public.watch_observation_links ol ON ol.watch_id=pw.id
  JOIN public.merchant_product_matches mm ON mm.id=ol.match_id AND mm.status='verified'
  WHERE pw.identity_confirmed AND pw.status IN ('not_monitored','watching') AND pw.watch_until>=(now() AT TIME ZONE 'UTC')::date
   AND NOT EXISTS(SELECT 1 FROM public.monitoring_revocation_audit ra WHERE ra.watch_id=pw.id)
   AND NOT EXISTS(SELECT 1 FROM public.monitoring_authorizations ma WHERE ma.watch_id=pw.id AND ma.revoked_at IS NULL
     AND ma.authorized_at<coalesce((SELECT nullif(e.details->>'authorized_since','')::timestamptz FROM public.engine_controls e WHERE e.engine_key='launch_collection'),'-infinity'::timestamptz))
   AND NOT EXISTS(SELECT 1 FROM public.price_collection_tasks x JOIN public.pe22_dispatches d ON d.task_id=x.id
     WHERE x.cycle=((now() AT TIME ZONE 'America/Toronto')-interval '6 hours')::date AND x.collection_key='pe23:'||ol.observation_context_id))
 ELSE 0 END
$fn$;
REVOKE ALL ON FUNCTION public.ds_collection_reserved(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ds_collection_reserved(uuid) TO service_role;

-- Chaque fragment est remplacé à sa première occurrence ; un fragment absent annule toute la migration.
DO $mig$
DECLARE r record; d text; pos integer;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('pe22_dispatch',
   'IF (SELECT count(*) FROM public.pe22_dispatches WHERE shared_quota_id=q.id)>=cfg.collection_max_calls THEN RETURN false; END IF;',
   'IF q.used>=q.credit_cap THEN RETURN false; END IF;'),
  ('ds_ident_reserve_quota_before_collection',
   'IF q.used::bigint+c>q.credit_cap THEN RETURN NULL; END IF;',
   'IF q.used::bigint+c+public.ds_collection_reserved(q.id)>q.credit_cap THEN RETURN NULL; END IF;'),
  ('ds_walmart_prepare',
   'cycle_date:=((now() AT TIME ZONE ''America/Toronto'')-interval ''6 hours'')::date;',
   'IF NOT EXISTS(SELECT 1 FROM public.ds_ident_quota eq WHERE eq.id=cfg.collection_quota_id AND eq.enabled AND clock_timestamp()>=eq.starts_at AND clock_timestamp()<eq.ends_at AND eq.used<eq.credit_cap) THEN RETURN jsonb_build_object(''status'',''envelope_full''); END IF;
 cycle_date:=((now() AT TIME ZONE ''America/Toronto'')-interval ''6 hours'')::date;'),
  ('ds_walmart_prepare',
   'AND NOT EXISTS(SELECT 1 FROM public.price_collection_tasks x WHERE x.cycle=cycle_date AND x.collection_key=''pe23:''||oc.id)',
   'AND ma.authorized_at>=coalesce((SELECT nullif(e.details->>''authorized_since'','''')::timestamptz FROM public.engine_controls e WHERE e.engine_key=''launch_collection''),''-infinity''::timestamptz)
   AND NOT EXISTS(SELECT 1 FROM public.price_collection_tasks x WHERE x.cycle=cycle_date AND x.collection_key=''pe23:''||oc.id)')
 ) AS v(fn,old,new) LOOP
  SELECT pg_get_functiondef(p.oid) INTO STRICT d FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='public' AND p.proname=r.fn;
  pos:=strpos(d,r.old);
  IF pos=0 THEN RAISE EXCEPTION 'fragment absent: % / %',r.fn,left(r.old,40); END IF;
  EXECUTE substr(d,1,pos-1)||r.new||substr(d,pos+length(r.old));
 END LOOP;
END $mig$;
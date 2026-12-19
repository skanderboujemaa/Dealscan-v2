DO $m$
DECLARE frags text[][] := ARRAY[
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,
   $a$SELECT * INTO w FROM public.price_watches WHERE id=cfg.watch_id;$a$,
   $b$cycle_date:=((now() AT TIME ZONE 'America/Toronto')-interval '6 hours')::date;
 SELECT pw.* INTO w FROM public.price_watches pw
  JOIN public.monitoring_authorizations ma ON ma.watch_id=pw.id AND ma.user_id=pw.user_id AND ma.revoked_at IS NULL AND ma.deadline>=(now() AT TIME ZONE 'UTC')::date
  JOIN public.watch_observation_links ol ON ol.watch_id=pw.id
  JOIN public.price_contexts oc ON oc.id=ol.observation_context_id
  JOIN public.merchants om ON om.id=oc.merchant_id
  JOIN public.products op ON op.id=oc.product_id
  JOIN public.product_source_lookups k ON k.source='bluecart_walmart_ca' AND k.gtin='match:'||op.gtin AND k.found
  WHERE pw.identity_confirmed AND pw.status IN ('not_monitored','watching') AND pw.watch_until>=(now() AT TIME ZONE 'UTC')::date
   AND NOT EXISTS(SELECT 1 FROM public.monitoring_revocation_audit ra WHERE ra.watch_id=pw.id)
   AND EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(pw.user_id) ap WHERE ap.watch_id=pw.id AND ap.context_id=pw.price_context_id AND ap.deadline=pw.watch_until)
   AND oc.is_complete AND btrim(oc.variant_key)<>'' AND oc.country='CA' AND oc.currency='CAD' AND oc.channel='online' AND oc.seller='merchant' AND (oc.zone_key ~ '^store:[0-9]+$' OR oc.zone_key='online')
   AND om.official_domain='walmart.ca' AND k.payload->>'status'='confirmed' AND k.payload->>'upc'=op.gtin AND k.payload->>'variant_key'=oc.variant_key AND k.payload->>'item_id' ~ '^[0-9]{1,30}$' AND nullif(btrim(k.payload->>'title'),'') IS NOT NULL
   AND k.fetched_at BETWEEN now()-interval '36 hours' AND now()
   AND NOT EXISTS(SELECT 1 FROM public.price_collection_tasks x WHERE x.cycle=cycle_date AND x.collection_key='pe23:'||oc.id)
  ORDER BY ma.authorized_at,pw.id LIMIT 1;$b$],
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,
   $a$IF NOT FOUND OR NOT w.identity_confirmed THEN RETURN jsonb_build_object('status','watch_missing'); END IF;$a$,
   $b$IF NOT FOUND OR NOT w.identity_confirmed THEN RETURN jsonb_build_object('status','nothing_due'); END IF;$b$],
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,
   $a$RETURN jsonb_build_object('status','dispatched','taskId',t.id,$a$,
   $b$INSERT INTO public.pe22_task_watch_bindings(task_id,user_id,watch_id,context_id)
  SELECT t.id,pw.user_id,pw.id,c.id FROM public.price_watches pw JOIN public.watch_observation_links ol ON ol.watch_id=pw.id AND ol.observation_context_id=c.id
  WHERE pw.id<>w.id AND pw.identity_confirmed AND pw.status IN ('not_monitored','watching')
   AND EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(pw.user_id) ap WHERE ap.watch_id=pw.id AND ap.context_id=pw.price_context_id AND ap.deadline=pw.watch_until AND ap.deadline>=(now() AT TIME ZONE 'UTC')::date)
   AND public.pe38_activate_watch(pw.user_id,pw.id) ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('status','dispatched','taskId',t.id,$b$],
  ARRAY[$f$public.pe22_dispatch(uuid,text,integer)$f$,$a$OR cfg.watch_id IS NULL OR cfg.collection_max_calls=0$a$,$b$OR cfg.collection_max_calls=0$b$],
  ARRAY[$f$public.pe22_dispatch(uuid,text,integer)$f$,$a$WHERE task_id=t.id AND watch_id=cfg.watch_id)$a$,$b$WHERE task_id=t.id)$b$],
  ARRAY[$f$public.pe22_dispatch(uuid,text,integer)$f$,$a$OR EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings WHERE task_id=t.id AND watch_id<>cfg.watch_id) THEN RETURN false; END IF;$a$,$b$THEN RETURN false; END IF;$b$],
  ARRAY[$f$public.ds_walmart_publish(uuid,integer,uuid,jsonb)$f$,$a$AND x.watch_id=cfg.watch_id AND x.context_id=p_context$a$,$b$AND x.context_id=p_context$b$],
  ARRAY[$f$public.ds_walmart_publish(uuid,integer,uuid,jsonb)$f$,$a$opportunity:=public.launch_open_opportunity(obs,cfg.watch_id);$a$,
   $b$SELECT max(public.launch_open_opportunity(obs,x.watch_id)::text)::uuid INTO opportunity FROM public.pe22_task_watch_bindings x WHERE x.task_id=p_task AND x.context_id=p_context;$b$]
 ];
 def text; i integer;
BEGIN
 FOR i IN 1..array_length(frags,1) LOOP
  def := pg_get_functiondef(frags[i][1]::regprocedure);
  IF (length(def)-length(replace(def,frags[i][2],'')))/length(frags[i][2])<>1 THEN RAISE EXCEPTION 'fragment introuvable ou ambigu dans % : %',frags[i][1],frags[i][2]; END IF;
  EXECUTE replace(def,frags[i][2],frags[i][3]);
 END LOOP;
END $m$;

CREATE FUNCTION public.collection_wake(p_kind text) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE origin text;
BEGIN
 IF p_kind='first' THEN
  BEGIN PERFORM cron.unschedule('dealscan-collection-first'); EXCEPTION WHEN OTHERS THEN NULL; END;
  UPDATE public.engine_controls SET details=details-'first_at',updated_at=now() WHERE engine_key='launch_collection';
 END IF;
 SELECT details->>'origin' INTO origin FROM public.engine_controls WHERE engine_key='launch_collection';
 RETURN public.wake_launch_collection(coalesce(origin,''));
END $$;

CREATE FUNCTION public.schedule_collection_wake(p_delay_seconds integer DEFAULT 300) RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE cfg public.launch_pilot_control%ROWTYPE; at_utc timestamp;
BEGIN
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton;
 -- Aucun réveil sans autorisation fournisseur ouverte : rien n'est promis sans relevé possible.
 IF NOT FOUND OR NOT cfg.enabled OR NOT cfg.collection_enabled OR cfg.collection_expires_at IS NULL OR cfg.collection_expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
 at_utc:=date_trunc('minute',(clock_timestamp()+make_interval(secs=>greatest(60,least(coalesce(p_delay_seconds,300),3600)))) AT TIME ZONE 'UTC')+interval '1 minute';
 -- Un seul réveil en attente : chaque nouvelle activation le repousse, les produits activés ensemble partagent le même passage.
 PERFORM cron.schedule('dealscan-collection-first',to_char(at_utc,'FMMI FMHH24 FMDD FMMM')||' *',$c$SELECT public.collection_wake('first')$c$);
 UPDATE public.engine_controls SET status='active',pause_reason=NULL,details=details||jsonb_build_object('first_at',to_char(at_utc,'YYYY-MM-DD"T"HH24:MI:SS"Z"')),updated_at=now() WHERE engine_key='launch_collection';
 RETURN at_utc AT TIME ZONE 'UTC';
END $$;

CREATE FUNCTION public.collection_cycle_status() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
 WITH cy AS (SELECT ((now() AT TIME ZONE 'America/Toronto')-interval '6 hours')::date AS d),
 a AS (SELECT ma.watch_id,ol.observation_context_id AS ctx FROM public.monitoring_authorizations ma LEFT JOIN public.watch_observation_links ol ON ol.watch_id=ma.watch_id
  WHERE ma.revoked_at IS NULL AND ma.deadline>=(now() AT TIME ZONE 'UTC')::date)
 SELECT jsonb_build_object('cycle',(SELECT d FROM cy),'authorized',count(*),'linked',count(ctx),
  'collected',count(*) FILTER (WHERE EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings b JOIN public.price_collection_tasks t ON t.id=b.task_id WHERE b.watch_id=a.watch_id AND t.cycle=(SELECT d FROM cy))),
  'tasks',(SELECT count(*) FROM public.price_collection_tasks t WHERE t.cycle=(SELECT d FROM cy) AND t.collection_key LIKE 'pe23:%'),
  'missed',count(ctx) FILTER (WHERE NOT EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings b JOIN public.price_collection_tasks t ON t.id=b.task_id WHERE b.watch_id=a.watch_id AND t.cycle=(SELECT d FROM cy)))) FROM a
$$;

REVOKE ALL ON FUNCTION public.collection_wake(text), public.schedule_collection_wake(integer), public.collection_cycle_status() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collection_wake(text), public.schedule_collection_wake(integer), public.collection_cycle_status() TO service_role;

UPDATE public.engine_controls SET details=(details-'runs'-'watch_id')||jsonb_build_object('origin','https://project--8bdfa5c5-021f-48bf-8569-cb0f8597cb98.lovable.app') WHERE engine_key='launch_collection';
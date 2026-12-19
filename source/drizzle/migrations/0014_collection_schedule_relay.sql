-- Fraîcheur de la correspondance marchande portée de 24 h à 36 h (préparation, envoi, publication) et relais du relevé programmé.
-- Installation : applique, annule (contrôle d'identité des trois fonctions), puis applique de nouveau, dans la même transaction.
DO $m$
DECLARE frags text[][] := ARRAY[
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,$a$l.fetched_at BETWEEN now()-interval '24 hours' AND now()$a$,$b$l.fetched_at BETWEEN now()-interval '36 hours' AND now()$b$],
  ARRAY[$f$public.pe22_task_authorized(uuid)$f$,$a$l.fetched_at BETWEEN now()-interval '24 hours' AND now()$a$,$b$l.fetched_at BETWEEN now()-interval '36 hours' AND now()$b$],
  ARRAY[$f$public.launch_publish_reviewed(uuid,integer,uuid,jsonb)$f$,$a$k.fetched_at BETWEEN now()-interval '24 hours' AND now()$a$,$b$k.fetched_at BETWEEN now()-interval '36 hours' AND now()$b$]
 ];
 before jsonb := '{}'::jsonb; def text; i integer; pass integer; fn text; o text; n text;
BEGIN
 FOR i IN 1..array_length(frags,1) LOOP before := before || jsonb_build_object(frags[i][1], md5(pg_get_functiondef(frags[i][1]::regprocedure))); END LOOP;
 FOREACH pass IN ARRAY ARRAY[1,2,3] LOOP
  FOR i IN 1..array_length(frags,1) LOOP
   fn := frags[i][1];
   IF pass=2 THEN o := frags[i][3]; n := frags[i][2]; ELSE o := frags[i][2]; n := frags[i][3]; END IF;
   def := pg_get_functiondef(fn::regprocedure);
   IF (length(def)-length(replace(def,o,'')))/length(o)<>1 THEN RAISE EXCEPTION 'fragment introuvable ou ambigu (passe %) dans % : %',pass,fn,o; END IF;
   EXECUTE replace(def,o,n);
  END LOOP;
  IF pass=2 THEN
   FOR i IN 1..array_length(frags,1) LOOP
    IF md5(pg_get_functiondef(frags[i][1]::regprocedure)) IS DISTINCT FROM before->>frags[i][1] THEN RAISE EXCEPTION 'retour arrière non identique : %',frags[i][1]; END IF;
   END LOOP;
  END IF;
 END LOOP;
END $m$;

-- Relais : le déclencheur programmé coupe après 5 s ; la base rappelle la route du relevé avec un jeton à usage unique (délai 120 s).
-- Inerte si le pilote est fermé ou expiré. Le rappel vise le déploiement qui a reçu l'appel programmé seulement s'il appartient à ce projet.
CREATE FUNCTION public.wake_launch_collection(p_origin text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cfg public.launch_pilot_control%ROWTYPE; base text; tok uuid;
BEGIN
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton;
 IF NOT FOUND OR NOT cfg.enabled OR NOT cfg.collection_enabled OR cfg.collection_expires_at IS NULL OR cfg.collection_expires_at<=clock_timestamp() THEN RETURN 0; END IF;
 SELECT substring(details->>'wake_url' from '^https://[^/]+') INTO base FROM public.engine_controls WHERE engine_key='receipt_worker';
 IF base IS NULL THEN RETURN 0; END IF;
 IF p_origin ~ '^https://[a-z0-9-]+\.lovable\.app$'
  AND position(substring(base from '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}') in p_origin)>0 THEN base:=p_origin; END IF;
 INSERT INTO public.job_wakeups DEFAULT VALUES RETURNING token INTO tok;
 PERFORM net.http_post(url:=base||'/api/public/jobs/launch-pilot',body:=jsonb_build_object('token',tok,'task','launch_collection'),
  headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=120000);
 RETURN 1;
END $$;
REVOKE ALL ON FUNCTION public.wake_launch_collection(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.wake_launch_collection(text) TO service_role;
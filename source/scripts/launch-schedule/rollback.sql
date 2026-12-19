-- Retour arrière de 0014 (fraîcheur 36 h → 24 h, relais du relevé programmé). La partie « fragments » est celle contrôlée à l'installation
-- (passe 2 : empreintes identiques aux fonctions d'origine). À exécuter en une transaction, après suppression de la tâche programmée.
DO $m$
DECLARE frags text[][] := ARRAY[
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,$a$l.fetched_at BETWEEN now()-interval '36 hours' AND now()$a$,$b$l.fetched_at BETWEEN now()-interval '24 hours' AND now()$b$],
  ARRAY[$f$public.pe22_task_authorized(uuid)$f$,$a$l.fetched_at BETWEEN now()-interval '36 hours' AND now()$a$,$b$l.fetched_at BETWEEN now()-interval '24 hours' AND now()$b$],
  ARRAY[$f$public.launch_publish_reviewed(uuid,integer,uuid,jsonb)$f$,$a$k.fetched_at BETWEEN now()-interval '36 hours' AND now()$a$,$b$k.fetched_at BETWEEN now()-interval '24 hours' AND now()$b$]
 ];
 def text; i integer;
BEGIN
 FOR i IN 1..array_length(frags,1) LOOP
  def := pg_get_functiondef(frags[i][1]::regprocedure);
  IF (length(def)-length(replace(def,frags[i][2],'')))/length(frags[i][2])<>1 THEN RAISE EXCEPTION 'fragment introuvable ou ambigu dans % : %',frags[i][1],frags[i][2]; END IF;
  EXECUTE replace(def,frags[i][2],frags[i][3]);
 END LOOP;
END $m$;
DROP FUNCTION public.wake_launch_collection(text);
-- Fermeture du pilote (réglages, non destructif : l'historique des relevés, des dispatches et des observations est conservé).
UPDATE public.launch_pilot_control SET enabled=false, collection_enabled=false, collection_publish=false WHERE singleton;
UPDATE public.pe33_budget SET enabled=false WHERE id=1;
UPDATE public.ds_ident_quota SET enabled=false WHERE account_ref='bluecart-free-iogo-watch-2026-12-17';
UPDATE public.engine_controls SET status='paused', pause_reason='rollback' WHERE engine_key IN ('launch_collection','bluecart_budget');

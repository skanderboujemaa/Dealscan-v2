-- Retour arrière de 0018 (renouvellement de la correspondance par le relevé). Non destructif : relevés, observations et journaux conservés.
-- 1. Remettre l'exigence de fraîcheur de 36 h à l'envoi :
DO $$ DECLARE f text; d text; n text; BEGIN
 FOREACH f IN ARRAY ARRAY['ds_walmart_prepare','pe22_task_authorized'] LOOP
  SELECT pg_get_functiondef(p.oid) INTO STRICT d FROM pg_proc p JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE ns.nspname='public' AND p.proname=f;
  n:=replace(d,'fetched_at<=now()','fetched_at BETWEEN now()-interval ''36 hours'' AND now()');
  IF n=d THEN RAISE EXCEPTION 'fragment absent: %',f; END IF;
  EXECUTE n;
 END LOOP; END $$;
-- 2. Retirer la fonction (le code serveur doit alors revenir à la version 20ba5c5) :
DROP FUNCTION IF EXISTS public.ds_match_reading(uuid,integer,boolean,jsonb);
-- 3. Les correspondances marquées « requalify » restent fermées jusqu'à une nouvelle vérification ; rien n'est rouvert automatiquement.
-- 4. Lecture des contextes de prix par les comptes connectés (seulement si elle doit vraiment être rétablie) :
--    GRANT SELECT ON public.price_contexts TO authenticated; CREATE POLICY "contexts read" ON public.price_contexts FOR SELECT TO authenticated USING (true);

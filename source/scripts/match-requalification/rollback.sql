-- Retour arrière de la requalification automatique. Le code serveur doit revenir à la version ac9836a.
-- L'historique (merchant_match_requalifications) est conservé : la table reste, réservée au serveur.
-- Refusé tant qu'une ligne porte plusieurs autorisations : l'ancienne contrainte d'unicité ne peut alors pas être rétablie sans perte.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.ds_ident_grant GROUP BY item_id,provider HAVING count(*)>1) THEN RAISE EXCEPTION 'retour arriere refuse: plusieurs autorisations par ligne'; END IF;
 IF EXISTS(SELECT 1 FROM public.merchant_match_requalifications WHERE state='open') THEN RAISE EXCEPTION 'retour arriere refuse: requalification ouverte'; END IF;
END $$;
DROP FUNCTION IF EXISTS public.ds_match_requalify_open(uuid,text);
DROP FUNCTION IF EXISTS public.ds_match_requalify_settle(uuid);
DROP INDEX IF EXISTS public.ds_ident_grant_one_enabled;
DROP INDEX IF EXISTS public.ds_ident_grant_item;
ALTER TABLE public.ds_ident_grant ADD CONSTRAINT ds_ident_grant_item_id_provider_key UNIQUE (item_id,provider);

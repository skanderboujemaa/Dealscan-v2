-- Retour arrière de 0015 (relevé multiproduits → un seul produit désigné). Non destructif : tâches, envois, observations et journaux sont conservés.
-- 1. Supprimer les réveils programmés :  SELECT cron.unschedule('dealscan-collection-first');  (et 'dealscan-collection-daily' s'il existe)
-- 2. Rejouer, en sens inverse, les fragments de drizzle/migrations/0015_autonomous_collection.sql : même bloc DO, colonnes 2 et 3 du
--    tableau « frags » interverties (le contrôle « fragment unique » protège contre une fonction déjà modifiée).
-- 3. Puis :
DROP FUNCTION IF EXISTS public.collection_wake(text);
DROP FUNCTION IF EXISTS public.schedule_collection_wake(integer);
DROP FUNCTION IF EXISTS public.collection_cycle_status();
UPDATE public.launch_pilot_control SET collection_enabled=false WHERE singleton;
UPDATE public.engine_controls SET status='paused', pause_reason='rollback', details=details-'first_at'-'daily_utc'-'origin' WHERE engine_key='launch_collection';

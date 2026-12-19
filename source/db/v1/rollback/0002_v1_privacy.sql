-- Rollback de db/v1/migrations/0002_v1_privacy.sql (base V1 jetable uniquement).
-- Attention : les chemins encore en attente dans file_deletions sont perdus ; vider la file avant si nécessaire.
BEGIN;
DROP FUNCTION IF EXISTS public.v1_export_user(uuid);
DROP FUNCTION IF EXISTS public.v1_purge_expired_receipts(date, integer);
DROP FUNCTION IF EXISTS public.v1_receipt_delete_after(uuid);
DROP TRIGGER IF EXISTS v1_receipts_file_deletion ON public.receipts;
DROP TRIGGER IF EXISTS v1_price_checks_file_deletion ON public.price_checks;
DROP TRIGGER IF EXISTS v1_refund_declarations_file_deletion ON public.refund_declarations;
DROP FUNCTION IF EXISTS public.v1_queue_file_deletion();
DROP TABLE IF EXISTS public.file_deletions;
-- Retour à la version 0001 du déclencheur d'inscription (sans consentements).
CREATE OR REPLACE FUNCTION public.v1_handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles (id) VALUES (NEW.id) ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END $$;
COMMIT;

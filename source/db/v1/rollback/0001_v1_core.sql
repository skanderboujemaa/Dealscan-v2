-- Rollback de db/v1/migrations/0001_v1_core.sql (base jetable V1 uniquement).
-- Les buckets « receipts » et « proofs » et leurs fichiers ne sont PAS retirés : Supabase interdit l'effacement direct
-- des tables de stockage (storage.protect_delete). Les vider puis les supprimer par l'API Storage ou la console si besoin.
BEGIN;
DROP POLICY IF EXISTS v1_storage_own_read ON storage.objects;
DROP POLICY IF EXISTS v1_storage_own_insert ON storage.objects;
DROP TRIGGER IF EXISTS v1_on_auth_user_created ON auth.users;
DROP FUNCTION IF EXISTS public.v1_wallet(uuid);
DROP FUNCTION IF EXISTS public.v1_reserve_ocr(uuid);
DROP FUNCTION IF EXISTS public.v1_handle_new_user();
DROP TABLE IF EXISTS public.audit_log;
DROP TABLE IF EXISTS public.ocr_usage;
DROP TABLE IF EXISTS public.notifications;
DROP TABLE IF EXISTS public.refund_declarations;
DROP TABLE IF EXISTS public.opportunities;
DROP TABLE IF EXISTS public.price_checks;
DROP TABLE IF EXISTS public.watches;
DROP TABLE IF EXISTS public.receipt_items;
DROP TABLE IF EXISTS public.receipt_analyses;
DROP TABLE IF EXISTS public.receipts;
DROP TABLE IF EXISTS public.policies;
DROP TABLE IF EXISTS public.merchants;
DROP TABLE IF EXISTS public.profiles;
DROP TABLE IF EXISTS public.v1_settings;
COMMIT;

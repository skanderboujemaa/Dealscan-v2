-- Rollback de db/v1/migrations/0004_v1_receipt_analysis.sql (base V1 jetable uniquement). Les données restent.
BEGIN;
DROP FUNCTION IF EXISTS public.v1_save_receipt_analysis(uuid, jsonb);
DROP FUNCTION IF EXISTS public.receipt_session_active();
COMMIT;

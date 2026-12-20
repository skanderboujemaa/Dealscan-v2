-- Rollback de db/v1/migrations/0005_v1_refund_declaration.sql (base V1 jetable uniquement). Les données restent.
BEGIN;
DROP FUNCTION IF EXISTS public.v1_declare_refund(uuid, uuid, text, integer, text);
COMMIT;

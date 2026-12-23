-- Rollback de db/v1/migrations/0006_v1_refund_reminder.sql (base V1 jetable uniquement).
-- Aucune ligne n'est effacée : l'ancienne contrainte revient en NOT VALID (les rappels déjà créés restent lisibles,
-- aucun nouveau rappel ne peut être créé).
BEGIN;
DROP FUNCTION IF EXISTS public.v1_refund_reminders(uuid);
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('price_check_reminder', 'opportunity', 'deadline_soon', 'receipt_read')) NOT VALID;
COMMIT;

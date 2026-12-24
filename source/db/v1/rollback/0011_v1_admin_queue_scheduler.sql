-- Rollback de db/v1/migrations/0011_v1_admin_queue_scheduler.sql (base V1 jetable uniquement).
-- Les notifications « admin_review » et « receipt_ready » sont retirées (sinon la contrainte de 0009 refuse) ;
-- le journal du planificateur est retiré ; les statuts « expiré » déjà posés restent (valeurs permises depuis 0001).
BEGIN;
DROP FUNCTION IF EXISTS public.v1_expire_after_deadline(date);
DROP TABLE IF EXISTS public.scheduler_runs;
DROP FUNCTION IF EXISTS public.v1_admin_correct_check(uuid, uuid, jsonb);
DROP FUNCTION IF EXISTS public.v1_admin_log_open(uuid, uuid);
DROP TRIGGER IF EXISTS v1_receipt_check_queued ON public.receipt_checks;
DROP FUNCTION IF EXISTS public.v1_notify_admins_review();
DELETE FROM public.notifications WHERE kind IN ('admin_review', 'receipt_ready');
ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('price_check_reminder', 'opportunity', 'deadline_soon', 'receipt_read', 'refund_reminder', 'price_protect'));
ALTER TABLE public.profiles DROP COLUMN IF EXISTS is_admin;
COMMIT;

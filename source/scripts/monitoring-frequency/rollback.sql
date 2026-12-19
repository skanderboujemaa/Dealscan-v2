-- Rollback of drizzle/migrations/0034_monitoring_frequency.sql: removes the settings row only.
BEGIN;
ALTER TABLE public.engine_controls DROP CONSTRAINT IF EXISTS engine_controls_monitoring_frequency_max;
DELETE FROM public.engine_controls WHERE engine_key = 'monitoring_frequency';
COMMIT;

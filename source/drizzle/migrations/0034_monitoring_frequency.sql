-- V2 phase 2.2: monitoring frequency settings (manual migration, outside the Drizzle journal, like 0033).
-- Data only: one engine_controls row read by src/lib/monitoring-frequency.ts (frequencyConfig).
-- One reading a day by default; more only when justified; never more than 6 a day (also enforced in code).
-- It enables nothing: workers, collection and pilot routes stay closed. Rollback: scripts/monitoring-frequency/rollback.sql.
BEGIN;
INSERT INTO public.engine_controls (engine_key, status, details)
VALUES ('monitoring_frequency', 'active', jsonb_build_object(
  'default_per_day', 1,
  'max_per_day', 6,
  'deadline_days', 3,
  'deadline_per_day', 3,
  'last_day_uses_max', true,
  'heavy_buyers', 5,
  'heavily_bought_per_day', 2,
  'variable_changes', 3,
  'variable_window_days', 7,
  'variable_per_day', 3,
  'scope', 'purchase_store_only'))
ON CONFLICT (engine_key) DO NOTHING;
-- The ceiling can be lowered, never raised above 6, and every level stays an integer from 1 to 6.
ALTER TABLE public.engine_controls ADD CONSTRAINT engine_controls_monitoring_frequency_max CHECK (
  engine_key <> 'monitoring_frequency' OR (
    jsonb_typeof(details->'max_per_day') = 'number'
    AND (details->>'max_per_day')::numeric BETWEEN 1 AND 6
    AND (NOT details ? 'default_per_day' OR (jsonb_typeof(details->'default_per_day') = 'number' AND (details->>'default_per_day')::numeric BETWEEN 1 AND 6))
    AND (NOT details ? 'deadline_per_day' OR (jsonb_typeof(details->'deadline_per_day') = 'number' AND (details->>'deadline_per_day')::numeric BETWEEN 1 AND 6))
    AND (NOT details ? 'heavily_bought_per_day' OR (jsonb_typeof(details->'heavily_bought_per_day') = 'number' AND (details->>'heavily_bought_per_day')::numeric BETWEEN 1 AND 6))
    AND (NOT details ? 'variable_per_day' OR (jsonb_typeof(details->'variable_per_day') = 'number' AND (details->>'variable_per_day')::numeric BETWEEN 1 AND 6))
  )
);
COMMIT;

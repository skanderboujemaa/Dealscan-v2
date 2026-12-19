-- Rollback de db/v1/migrations/0003_v1_online_prices.sql (base V1 jetable uniquement).
-- Les opportunités issues d'un relevé en ligne (sans prix vu par le client) sont effacées : sans 0003, une opportunité
-- exige un prix vu par le client.
BEGIN;
DROP FUNCTION IF EXISTS public.v1_settle_price_reading(uuid, integer, jsonb);
DROP FUNCTION IF EXISTS public.v1_reserve_price_reading(text, text, integer, date);
DELETE FROM public.opportunities WHERE price_check_id IS NULL;
ALTER TABLE public.opportunities DROP CONSTRAINT IF EXISTS opportunities_one_source;
ALTER TABLE public.opportunities DROP COLUMN IF EXISTS online_reading_id;
ALTER TABLE public.opportunities ALTER COLUMN price_check_id SET NOT NULL;
DROP TABLE IF EXISTS public.online_price_readings;
DROP TABLE IF EXISTS public.price_reading_reservations;
DROP TABLE IF EXISTS public.price_provider_budget;
COMMIT;

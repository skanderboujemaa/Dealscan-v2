-- DealScan V1 — relevés automatiques de prix en ligne (fournisseur interchangeable, premier essai : Apify / bestbuy.ca).
-- Base V1 jetable uniquement. Rollback : db/v1/rollback/0003_v1_online_prices.sql.
-- Plafond DUR : 10,00 $ au total et 20 produits maximum par fournisseur ; arrêt automatique au plafond.
-- Fournisseur FERMÉ par défaut (enabled = false) : l'ouverture demande l'accord écrit du propriétaire.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.file_deletions') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0002_v1_privacy.sql.'; END IF;
  IF to_regclass('public.online_price_readings') IS NOT NULL THEN RAISE EXCEPTION 'DealScan V1 : 0003 déjà appliquée.'; END IF;
END $$;

-- 16. Budget par fournisseur. Les bornes sont dans la table : impossible de dépasser 10 $ ou 20 produits, même par erreur.
CREATE TABLE public.price_provider_budget (
  provider text PRIMARY KEY CHECK (provider ~ '^[a-z0-9_]{3,40}$'),
  enabled boolean NOT NULL DEFAULT false,
  cap_cents integer NOT NULL DEFAULT 1000 CHECK (cap_cents BETWEEN 0 AND 1000),
  spent_cents integer NOT NULL DEFAULT 0 CHECK (spent_cents >= 0),
  max_products integer NOT NULL DEFAULT 20 CHECK (max_products BETWEEN 0 AND 20),
  stopped_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.price_provider_budget (provider) VALUES ('apify_bestbuy_ca');

-- 17. Réservations : une par produit et par jour (jamais deux relevés le même jour), réservées AVANT l'appel payant.
CREATE TABLE public.price_reading_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL REFERENCES public.price_provider_budget(provider),
  sku text NOT NULL CHECK (sku ~ '^[0-9]{1,20}$'),
  day date NOT NULL,
  estimate_cents integer NOT NULL CHECK (estimate_cents > 0),
  charged_cents integer CHECK (charged_cents >= 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'read', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  UNIQUE (provider, sku, day)
);

-- 18. Prix en ligne relevés : donnée publique par produit (aucune donnée personnelle), jamais un prix en magasin.
CREATE TABLE public.online_price_readings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid NOT NULL UNIQUE REFERENCES public.price_reading_reservations(id),
  provider text NOT NULL,
  merchant_id uuid NOT NULL REFERENCES public.merchants(id),
  sku text NOT NULL CHECK (sku ~ '^[0-9]{1,20}$'),
  price_cents integer NOT NULL CHECK (price_cents > 0),
  regular_price_cents integer CHECK (regular_price_cents > 0),
  currency text NOT NULL CHECK (currency = 'CAD'),
  province text CHECK (province ~ '^[A-Z]{2}$'),
  sold_by_merchant boolean,
  available boolean,
  observed_at timestamptz NOT NULL,
  observed_on date NOT NULL,
  kind text NOT NULL DEFAULT 'online_price_observed' CHECK (kind = 'online_price_observed'),
  source jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, sku, observed_on)
);
CREATE INDEX online_price_readings_sku ON public.online_price_readings (sku, observed_on DESC);

-- Une opportunité peut venir d'un prix vu par le client OU d'un relevé en ligne (exactement un des deux).
ALTER TABLE public.opportunities ALTER COLUMN price_check_id DROP NOT NULL;
ALTER TABLE public.opportunities ADD COLUMN online_reading_id uuid REFERENCES public.online_price_readings(id) ON DELETE SET NULL;
ALTER TABLE public.opportunities ADD CONSTRAINT opportunities_one_source
  CHECK ((price_check_id IS NOT NULL)::int + (online_reading_id IS NOT NULL)::int <= 1);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['price_provider_budget', 'price_reading_reservations', 'online_price_readings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- Réserve un relevé AVANT l'appel payant. Atomique (verrou sur la ligne budget).
-- Retourne 'reserved:<id>', 'disabled', 'already_today', 'product_limit' ou 'budget_exhausted'.
CREATE FUNCTION public.v1_reserve_price_reading(p_provider text, p_sku text, p_estimate_cents integer, p_day date DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  b public.price_provider_budget;
  d date := coalesce(p_day, (now() AT TIME ZONE 'America/Toronto')::date);
  committed integer;
  products integer;
  rid uuid;
BEGIN
  IF p_estimate_cents IS NULL OR p_estimate_cents < 1 THEN RAISE EXCEPTION 'invalid estimate'; END IF;
  SELECT * INTO b FROM public.price_provider_budget WHERE provider = p_provider FOR UPDATE;
  IF NOT FOUND OR NOT b.enabled THEN RETURN 'disabled'; END IF;
  IF EXISTS (SELECT 1 FROM public.price_reading_reservations WHERE provider = p_provider AND sku = p_sku AND day = d) THEN
    RETURN 'already_today';
  END IF;
  SELECT count(DISTINCT sku) INTO products FROM public.price_reading_reservations WHERE provider = p_provider;
  IF products >= b.max_products AND NOT EXISTS (SELECT 1 FROM public.price_reading_reservations WHERE provider = p_provider AND sku = p_sku) THEN
    RETURN 'product_limit';
  END IF;
  -- Dépense engagée = dépense réglée + estimations encore ouvertes.
  SELECT b.spent_cents + coalesce(sum(estimate_cents), 0) INTO committed
    FROM public.price_reading_reservations WHERE provider = p_provider AND status = 'reserved';
  IF committed + p_estimate_cents > b.cap_cents THEN
    UPDATE public.price_provider_budget SET enabled = false, stopped_reason = 'budget_cap_reached', updated_at = now() WHERE provider = p_provider;
    RETURN 'budget_exhausted';
  END IF;
  INSERT INTO public.price_reading_reservations (provider, sku, day, estimate_cents) VALUES (p_provider, p_sku, d, p_estimate_cents) RETURNING id INTO rid;
  RETURN 'reserved:' || rid;
END $$;

-- Règle une réservation. Montant débité = le plus élevé de l'estimation et du coût annoncé (prudence).
-- Au plafond : arrêt automatique (enabled = false). Un relevé n'est enregistré qu'avec un prix valide.
CREATE FUNCTION public.v1_settle_price_reading(p_reservation uuid, p_reported_cents integer, p_reading jsonb)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.price_reading_reservations;
  charge integer;
  b public.price_provider_budget;
BEGIN
  SELECT * INTO b FROM public.price_provider_budget p WHERE p.provider = (SELECT provider FROM public.price_reading_reservations WHERE id = p_reservation) FOR UPDATE;
  SELECT * INTO r FROM public.price_reading_reservations WHERE id = p_reservation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown reservation'; END IF;
  IF r.status <> 'reserved' THEN RETURN 'already_settled'; END IF;
  charge := greatest(r.estimate_cents, coalesce(p_reported_cents, 0));
  UPDATE public.price_provider_budget SET spent_cents = spent_cents + charge, updated_at = now() WHERE provider = r.provider;
  UPDATE public.price_provider_budget SET enabled = false, stopped_reason = 'budget_cap_reached'
    WHERE provider = r.provider AND spent_cents >= cap_cents;
  IF p_reading IS NULL THEN
    UPDATE public.price_reading_reservations SET status = 'failed', charged_cents = charge, settled_at = now() WHERE id = r.id;
    RETURN 'failed';
  END IF;
  INSERT INTO public.online_price_readings (reservation_id, provider, merchant_id, sku, price_cents, regular_price_cents, currency,
    province, sold_by_merchant, available, observed_at, observed_on, source)
  VALUES (r.id, r.provider, (p_reading->>'merchant_id')::uuid, r.sku, (p_reading->>'price_cents')::integer,
    nullif(p_reading->>'regular_price_cents', '')::integer, p_reading->>'currency', nullif(p_reading->>'province', ''),
    (p_reading->>'sold_by_merchant')::boolean, (p_reading->>'available')::boolean, (p_reading->>'observed_at')::timestamptz,
    r.day, p_reading->'source');
  UPDATE public.price_reading_reservations SET status = 'read', charged_cents = charge, settled_at = now() WHERE id = r.id;
  RETURN 'read';
END $$;

REVOKE ALL ON FUNCTION public.v1_reserve_price_reading(text, text, integer, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.v1_settle_price_reading(uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_reserve_price_reading(text, text, integer, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.v1_settle_price_reading(uuid, integer, jsonb) TO service_role;

COMMIT;

-- DealScan V1 — Price Protect SIMULÉ : une marque finance une baisse de prix ; la cliente choisit, une seule fois,
-- entre une carte cadeau de l'enseigne et un coupon de la marque. DealScan ne détient jamais d'argent : il remet un code.
-- Base V1 jetable uniquement. Rollback : db/v1/rollback/0009_v1_price_protect.sql.
-- Aucun planificateur, aucun worker, aucun courriel ; aucun hasard : les codes viennent d'une séquence (fictifs).
-- Toutes les écritures passent par les fonctions ci-dessous (service_role) ; le navigateur ne fait que lire les siennes.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'v1_declare_refund' AND prosrc LIKE '%0008 : preuve facultative%') THEN
    RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0001 à 0008.';
  END IF;
  IF to_regclass('public.protection_offers') IS NOT NULL THEN RAISE EXCEPTION 'DealScan V1 : 0009 déjà appliquée.'; END IF;
END $$;

-- 1. Marques (catalogue public). Le logo est un fichier de l'app (/brands/…), jamais une adresse externe.
CREATE TABLE public.brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  logo_path text CHECK (logo_path ~ '^/brands/[a-z0-9-]{1,60}\.(svg|png|jpg|webp)$'),
  accent_color text NOT NULL CHECK (accent_color ~ '^#[0-9a-fA-F]{6}$'),
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Offres de protection : produits visés (par SKU, jamais par nom), fenêtre, montants, budget plafonné.
-- coupon_cents = valeur du coupon de la marque (carte cadeau + bonus) ; gift_card_cents = carte cadeau de l'enseigne.
CREATE TABLE public.protection_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id uuid NOT NULL REFERENCES public.brands(id) ON DELETE RESTRICT,
  merchant_id uuid NOT NULL REFERENCES public.merchants(id) ON DELETE RESTRICT,
  window_days integer NOT NULL DEFAULT 14 CHECK (window_days BETWEEN 1 AND 90),
  drop_cents integer NOT NULL CHECK (drop_cents > 0),
  gift_card_cents integer NOT NULL CHECK (gift_card_cents > 0 AND gift_card_cents <= drop_cents),
  coupon_cents integer NOT NULL CHECK (coupon_cents >= gift_card_cents),
  coupon_valid_days integer NOT NULL CHECK (coupon_valid_days BETWEEN 1 AND 365),
  budget_cents integer NOT NULL CHECK (budget_cents >= 0),
  reserved_cents integer NOT NULL DEFAULT 0 CHECK (reserved_cents >= 0),
  is_active boolean NOT NULL DEFAULT true,
  simulated boolean NOT NULL DEFAULT true CHECK (simulated),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reserved_cents <= budget_cents)
);
CREATE TABLE public.protection_offer_products (
  offer_id uuid NOT NULL REFERENCES public.protection_offers(id) ON DELETE CASCADE,
  sku text NOT NULL CHECK (sku ~ '^[0-9]{1,20}$'),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  PRIMARY KEY (offer_id, sku)
);

-- 3. Baisse protégée d'une ligne de ticket, et choix définitif de la cliente.
-- La ligne de ticket peut être supprimée (ticket effacé) : la baisse et son code restent à la cliente jusqu'à la
-- suppression du compte.
CREATE TABLE public.protection_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  offer_id uuid NOT NULL REFERENCES public.protection_offers(id) ON DELETE RESTRICT,
  receipt_item_id uuid REFERENCES public.receipt_items(id) ON DELETE SET NULL,
  sku text NOT NULL,
  product_label text NOT NULL,
  drop_cents integer NOT NULL CHECK (drop_cents > 0),
  gift_card_cents integer NOT NULL CHECK (gift_card_cents > 0),
  coupon_cents integer NOT NULL CHECK (coupon_cents > 0),
  reserved_cents integer NOT NULL CHECK (reserved_cents >= 0),
  drop_on date NOT NULL,
  choice text CHECK (choice IN ('gift_card', 'coupon')),
  chosen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offer_id, receipt_item_id),
  CHECK ((choice IS NULL) = (chosen_at IS NULL))
);
CREATE INDEX protection_events_user ON public.protection_events (user_id, created_at DESC);

-- 4. Coupons et cartes cadeaux remis (codes FICTIFS). expires_on NULL = expiration inconnue (carte cadeau).
CREATE SEQUENCE public.protection_code_seq START 1;
CREATE TABLE public.protection_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_id uuid NOT NULL UNIQUE REFERENCES public.protection_events(id) ON DELETE CASCADE,
  offer_id uuid NOT NULL REFERENCES public.protection_offers(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('gift_card', 'coupon')),
  value_cents integer NOT NULL CHECK (value_cents > 0),
  code text NOT NULL UNIQUE CHECK (code ~ '^FICTIF-[CG]-[0-9]{8}$'),
  status text NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'used', 'expired')),
  expires_on date,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'used') = (used_at IS NOT NULL))
);
CREATE INDEX protection_rewards_user ON public.protection_rewards (user_id, created_at DESC);

-- Notification « <Marque> a baissé de 10 $ : choisis ton avantage ».
ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('price_check_reminder', 'opportunity', 'deadline_soon', 'receipt_read', 'refund_reminder', 'price_protect'));
ALTER TABLE public.notifications ADD COLUMN protection_event_id uuid REFERENCES public.protection_events(id) ON DELETE CASCADE;

-- Accès : catalogue lisible ; baisses et coupons : chacun les siens, en lecture seule.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['brands','protection_offers','protection_offer_products','protection_events','protection_rewards'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['brands','protection_offers','protection_offer_products'] LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)', t || '_read', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['protection_events','protection_rewards'] LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (user_id = auth.uid())', t || '_own_select', t);
  END LOOP;
END $$;
REVOKE ALL ON SEQUENCE public.protection_code_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SEQUENCE public.protection_code_seq TO service_role;

-- Simulation d'une baisse Price Protect sur une ligne du ticket de la cliente (outils de test, base locale).
-- p_today : jour simulé fourni par le serveur. Contrôles : ligne à elle, SKU visé par une offre active de la même
-- enseigne, achat dans la fenêtre, budget suffisant (la valeur maximale est réservée). Idempotent par ligne et offre.
-- Retour : {status: created|already|not_covered|outside_window|budget_exhausted|unknown_item, event_id}.
CREATE FUNCTION public.v1_simulate_price_protect(p_user uuid, p_item uuid, p_today date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  it record;
  o public.protection_offers;
  prod public.protection_offer_products;
  ev uuid;
  notif boolean;
BEGIN
  IF p_user IS NULL OR p_item IS NULL OR p_today IS NULL THEN RETURN jsonb_build_object('status', 'unknown_item'); END IF;
  SELECT i.id, i.sku, r.purchase_date, r.merchant_id INTO it
    FROM public.receipt_items i JOIN public.receipts r ON r.id = i.receipt_id
    WHERE i.id = p_item AND i.user_id = p_user;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'unknown_item'); END IF;
  IF it.sku IS NULL OR it.merchant_id IS NULL THEN RETURN jsonb_build_object('status', 'not_covered'); END IF;
  -- Offre la plus ancienne qui vise ce SKU chez cette enseigne (ordre fixe, aucun tirage). Verrouillée : budget.
  SELECT o2.* INTO o FROM public.protection_offers o2
    JOIN public.protection_offer_products p ON p.offer_id = o2.id AND p.sku = it.sku
    WHERE o2.is_active AND o2.merchant_id = it.merchant_id
    ORDER BY o2.created_at, o2.id LIMIT 1 FOR UPDATE OF o2;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_covered'); END IF;
  SELECT * INTO prod FROM public.protection_offer_products WHERE offer_id = o.id AND sku = it.sku;
  SELECT id INTO ev FROM public.protection_events WHERE offer_id = o.id AND receipt_item_id = it.id;
  IF FOUND THEN RETURN jsonb_build_object('status', 'already', 'event_id', ev); END IF;
  IF it.purchase_date IS NULL OR p_today < it.purchase_date OR p_today - it.purchase_date > o.window_days THEN
    RETURN jsonb_build_object('status', 'outside_window');
  END IF;
  IF o.reserved_cents + o.coupon_cents > o.budget_cents THEN RETURN jsonb_build_object('status', 'budget_exhausted'); END IF;

  UPDATE public.protection_offers SET reserved_cents = reserved_cents + o.coupon_cents WHERE id = o.id;
  INSERT INTO public.protection_events (user_id, offer_id, receipt_item_id, sku, product_label, drop_cents,
      gift_card_cents, coupon_cents, reserved_cents, drop_on)
    VALUES (p_user, o.id, it.id, it.sku, prod.label, o.drop_cents, o.gift_card_cents, o.coupon_cents, o.coupon_cents, p_today)
    RETURNING id INTO ev;
  notif := coalesce((SELECT p.notifications_enabled FROM public.profiles p WHERE p.id = p_user), true);
  IF notif THEN
    INSERT INTO public.notifications (user_id, kind, protection_event_id, params, dedupe_key)
      VALUES (p_user, 'price_protect', ev,
        jsonb_build_object('dropCents', o.drop_cents, 'giftCardCents', o.gift_card_cents, 'couponCents', o.coupon_cents),
        'price_protect:' || ev::text)
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;
  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
    VALUES (p_user, 'protect.simulated', 'protection_event', ev,
      jsonb_build_object('offer', o.id, 'drop_cents', o.drop_cents, 'reserved_cents', o.coupon_cents));
  RETURN jsonb_build_object('status', 'created', 'event_id', ev);
END $$;

-- Choix définitif et idempotent. Le même choix répété renvoie le même code ; un autre choix est refusé.
-- Carte cadeau : la part non utilisée de la réservation est rendue au budget de l'offre.
-- Retour : {status: saved|unchanged|already_chosen|unknown_event|invalid_choice, reward_id}.
CREATE FUNCTION public.v1_choose_protect(p_user uuid, p_event uuid, p_choice text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e public.protection_events;
  o public.protection_offers;
  rid uuid;
  val integer;
  keep integer;
BEGIN
  IF p_choice IS NULL OR p_choice NOT IN ('gift_card', 'coupon') THEN RETURN jsonb_build_object('status', 'invalid_choice'); END IF;
  IF p_user IS NULL OR p_event IS NULL THEN RETURN jsonb_build_object('status', 'unknown_event'); END IF;
  SELECT * INTO e FROM public.protection_events WHERE id = p_event AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'unknown_event'); END IF;
  IF e.choice IS NOT NULL THEN
    SELECT id INTO rid FROM public.protection_rewards WHERE event_id = e.id;
    RETURN jsonb_build_object('status', CASE WHEN e.choice = p_choice THEN 'unchanged' ELSE 'already_chosen' END, 'reward_id', rid);
  END IF;
  SELECT * INTO o FROM public.protection_offers WHERE id = e.offer_id FOR UPDATE;
  val := CASE p_choice WHEN 'coupon' THEN e.coupon_cents ELSE e.gift_card_cents END;
  keep := least(val, e.reserved_cents);
  UPDATE public.protection_offers SET reserved_cents = reserved_cents - (e.reserved_cents - keep) WHERE id = o.id;
  UPDATE public.protection_events SET choice = p_choice, chosen_at = now(), reserved_cents = keep WHERE id = e.id;
  INSERT INTO public.protection_rewards (user_id, event_id, offer_id, kind, value_cents, code, expires_on)
    VALUES (p_user, e.id, o.id, p_choice, val,
      'FICTIF-' || CASE p_choice WHEN 'coupon' THEN 'C' ELSE 'G' END || '-' || lpad(nextval('public.protection_code_seq')::text, 8, '0'),
      CASE p_choice WHEN 'coupon' THEN (now() AT TIME ZONE 'America/Toronto')::date + o.coupon_valid_days ELSE NULL END)
    RETURNING id INTO rid;
  UPDATE public.notifications SET read_at = coalesce(read_at, now()) WHERE protection_event_id = e.id AND user_id = p_user;
  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
    VALUES (p_user, 'protect.chosen', 'protection_event', e.id, jsonb_build_object('choice', p_choice, 'value_cents', val));
  RETURN jsonb_build_object('status', 'saved', 'reward_id', rid);
END $$;

-- « Marquer comme utilisé » : déclaré par la cliente (simulation). Retour : saved|unchanged|expired|unknown_reward.
CREATE FUNCTION public.v1_mark_reward_used(p_user uuid, p_reward uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.protection_rewards;
BEGIN
  IF p_user IS NULL OR p_reward IS NULL THEN RETURN 'unknown_reward'; END IF;
  SELECT * INTO r FROM public.protection_rewards WHERE id = p_reward AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_reward'; END IF;
  IF r.status = 'used' THEN RETURN 'unchanged'; END IF;
  IF r.status = 'expired' OR (r.expires_on IS NOT NULL AND r.expires_on < (now() AT TIME ZONE 'America/Toronto')::date) THEN
    UPDATE public.protection_rewards SET status = 'expired' WHERE id = r.id;
    RETURN 'expired';
  END IF;
  UPDATE public.protection_rewards SET status = 'used', used_at = now() WHERE id = r.id;
  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
    VALUES (p_user, 'reward.used', 'protection_reward', r.id, jsonb_build_object('declared_by', 'client'));
  RETURN 'saved';
END $$;

-- Coupons expirés : passés à « expiré » quand la cliente ouvre l'app (jour de la base, fuseau America/Toronto).
CREATE FUNCTION public.v1_expire_rewards(p_user uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer;
BEGIN
  IF p_user IS NULL THEN RETURN 0; END IF;
  UPDATE public.protection_rewards SET status = 'expired'
    WHERE user_id = p_user AND status = 'available' AND expires_on IS NOT NULL
      AND expires_on < (now() AT TIME ZONE 'America/Toronto')::date;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['v1_simulate_price_protect(uuid,uuid,date)', 'v1_choose_protect(uuid,uuid,text)',
    'v1_mark_reward_used(uuid,uuid)', 'v1_expire_rewards(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

-- Loi 25 : l'export contient aussi les baisses protégées et les coupons (0009 : price protect).
CREATE OR REPLACE FUNCTION public.v1_export_user(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'format', 'dealscan-v1-export',
    'exported_at', now(),
    'profile', (SELECT to_jsonb(p) FROM public.profiles p WHERE p.id = p_user),
    'receipts', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.receipts x WHERE x.user_id = p_user), '[]'),
    'receipt_analyses', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.receipt_analyses x WHERE x.user_id = p_user), '[]'),
    'receipt_items', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.receipt_id, x.line_number) FROM public.receipt_items x WHERE x.user_id = p_user), '[]'),
    'watches', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.watches x WHERE x.user_id = p_user), '[]'),
    'price_checks', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.price_checks x WHERE x.user_id = p_user), '[]'),
    'opportunities', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.assessed_at) FROM public.opportunities x WHERE x.user_id = p_user), '[]'),
    'refund_declarations', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.declared_at) FROM public.refund_declarations x WHERE x.user_id = p_user), '[]'),
    'protection_events', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.protection_events x WHERE x.user_id = p_user), '[]'),
    'protection_rewards', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.protection_rewards x WHERE x.user_id = p_user), '[]'),
    'notifications', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.notifications x WHERE x.user_id = p_user), '[]'),
    'ocr_usage', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.day) FROM public.ocr_usage x WHERE x.user_id = p_user), '[]'),
    'audit_log', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.audit_log x WHERE x.actor_id = p_user), '[]'))
  WHERE p_user IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.v1_export_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_export_user(uuid) TO service_role;

COMMIT;

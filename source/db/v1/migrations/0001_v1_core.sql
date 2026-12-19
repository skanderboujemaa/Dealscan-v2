-- DealScan V1 — schéma compact (base NEUVE uniquement, jamais sur l'ancienne base de 61 tables).
-- Rollback : db/v1/rollback/0001_v1_core.sql. À appliquer seulement sur une base jetable tant que la V1 n'est pas validée.
-- Règles : toute donnée d'un utilisateur disparaît avec son compte (ON DELETE CASCADE) ; le navigateur ne fait que lire
-- ses propres lignes (RLS) ; toutes les écritures passent par le serveur (service_role) ; montants en cents.

BEGIN;

-- Garde : refuse une base qui contient déjà l'ancien moteur ou une V1.
DO $$
BEGIN
  IF to_regclass('public.receipts') IS NOT NULL OR to_regclass('public.price_watches') IS NOT NULL OR to_regclass('public.v1_settings') IS NOT NULL THEN
    RAISE EXCEPTION 'DealScan V1 : base non neuve (tables existantes). Utilisez une base jetable vide.';
  END IF;
END $$;

-- 1. Réglages globaux (une seule ligne). Lecture OCR fermée par défaut : ocr_global_daily_limit = 0.
CREATE TABLE public.v1_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  ocr_global_daily_limit integer NOT NULL DEFAULT 0 CHECK (ocr_global_daily_limit >= 0),
  ocr_user_daily_limit integer NOT NULL DEFAULT 3 CHECK (ocr_user_daily_limit >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.v1_settings DEFAULT VALUES;

-- 2. Profils (un par compte). Consentements horodatés ; null = non donné.
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  language text NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'en')),
  region text CHECK (region ~ '^[A-Z]{2}$'),
  is_member boolean,
  notifications_enabled boolean NOT NULL DEFAULT true,
  privacy_accepted_at timestamptz,
  ocr_transfer_accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Enseignes et 4. politiques (données publiques, importées de CA V4 ; aucune donnée personnelle).
CREATE TABLE public.merchants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  country text NOT NULL DEFAULT 'CA',
  aliases text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  external_id text NOT NULL UNIQUE,
  merchant_id uuid NOT NULL REFERENCES public.merchants(id) ON DELETE CASCADE,
  library_version text NOT NULL,
  policy_status text NOT NULL,
  data jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  imported_at timestamptz NOT NULL DEFAULT now()
);

-- 5. Tickets.
CREATE TABLE public.receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  file_hash text NOT NULL CHECK (file_hash ~ '^[0-9a-f]{64}$'),
  storage_path text NOT NULL,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  file_size integer NOT NULL CHECK (file_size > 0),
  status text NOT NULL DEFAULT 'pending_analysis' CHECK (status IN ('pending_analysis', 'completed', 'needs_review', 'failed')),
  failure_code text,
  merchant_id uuid REFERENCES public.merchants(id) ON DELETE SET NULL,
  merchant_name_raw text,
  store_ref text,
  purchase_date date,
  original_purchase_date date,
  total_cents integer CHECK (total_cents >= 0),
  currency text NOT NULL DEFAULT 'CAD',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, file_hash)
);
CREATE INDEX receipts_pending ON public.receipts (created_at) WHERE status = 'pending_analysis';

-- 6. Résultat de lecture (versionné, garde la première lecture pour l'audit).
CREATE TABLE public.receipt_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  provider text NOT NULL,
  model text,
  extracted jsonb NOT NULL,
  normalized jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (receipt_id, version)
);

-- 7. Lignes du ticket. original_values = valeurs de la première lecture avant correction par le client.
CREATE TABLE public.receipt_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE CASCADE,
  analysis_id uuid NOT NULL REFERENCES public.receipt_analyses(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  line_number integer NOT NULL CHECK (line_number >= 1),
  raw_description text NOT NULL,
  sku text CHECK (sku ~ '^[0-9]{1,20}$'),
  quantity numeric CHECK (quantity > 0),
  unit_price_cents integer CHECK (unit_price_cents >= 0),
  total_price_cents integer,
  original_values jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (analysis_id, line_number)
);

-- 8. Surveillances : une par ligne achetée, avec la date limite de la politique.
CREATE TABLE public.watches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  receipt_item_id uuid NOT NULL UNIQUE REFERENCES public.receipt_items(id) ON DELETE CASCADE,
  merchant_id uuid NOT NULL REFERENCES public.merchants(id),
  policy_id uuid REFERENCES public.policies(id) ON DELETE SET NULL,
  purchase_date date NOT NULL,
  paid_unit_cents integer NOT NULL CHECK (paid_unit_cents > 0),
  quantity numeric CHECK (quantity > 0),
  deadline date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX watches_active_deadline ON public.watches (deadline) WHERE status = 'active';

-- 9. Prix vus par le client : toujours « déclaré », jamais « vérifié ».
CREATE TABLE public.price_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  watch_id uuid NOT NULL REFERENCES public.watches(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  observed_cents integer NOT NULL CHECK (observed_cents > 0),
  seen_at text NOT NULL CHECK (seen_at IN ('merchant_store', 'merchant_online', 'competitor')),
  competitor_name text,
  observed_on date NOT NULL,
  proof_path text,
  source text NOT NULL DEFAULT 'user_declared' CHECK (source = 'user_declared'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((seen_at = 'competitor') = (competitor_name IS NOT NULL))
);

-- 10. Opportunités : résultat du serveur pour une surveillance (une seule par surveillance).
CREATE TABLE public.opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  watch_id uuid NOT NULL UNIQUE REFERENCES public.watches(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  price_check_id uuid NOT NULL REFERENCES public.price_checks(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('to_confirm', 'eligible', 'not_eligible', 'claim_in_progress', 'refund_received', 'rejected', 'expired')),
  potential_cents integer NOT NULL DEFAULT 0 CHECK (potential_cents >= 0),
  reasons text[] NOT NULL DEFAULT '{}',
  assessed_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 11. Remboursements déclarés par le client (jamais un versement DealScan). Le dernier par opportunité fait foi.
CREATE TABLE public.refund_declarations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id uuid NOT NULL REFERENCES public.opportunities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount_cents integer NOT NULL CHECK (amount_cents >= 0),
  proof_path text,
  declared_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refund_declarations_latest ON public.refund_declarations (opportunity_id, declared_at DESC, id DESC);

-- 12. Notifications et rappels : codes stables + paramètres ; le client traduit (FR/EN).
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('price_check_reminder', 'opportunity', 'deadline_soon', 'receipt_read')),
  watch_id uuid REFERENCES public.watches(id) ON DELETE CASCADE,
  opportunity_id uuid REFERENCES public.opportunities(id) ON DELETE CASCADE,
  receipt_id uuid REFERENCES public.receipts(id) ON DELETE CASCADE,
  params jsonb NOT NULL DEFAULT '{}',
  due_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  dedupe_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_due ON public.notifications (user_id, due_at DESC);

-- 13. Compteur de lectures OCR par utilisateur et par jour (plafond).
CREATE TABLE public.ocr_usage (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL,
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  PRIMARY KEY (user_id, day)
);

-- 14. Journal d'audit : l'auteur devient NULL à la suppression du compte (aucun identifiant ne survit).
CREATE TABLE public.audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Accès : RLS partout ; le navigateur lit ses propres lignes, rien de plus.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['v1_settings','profiles','merchants','policies','receipts','receipt_analyses','receipt_items','watches',
    'price_checks','opportunities','refund_declarations','notifications','ocr_usage','audit_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['receipts','receipt_analyses','receipt_items','watches','price_checks','opportunities',
    'refund_declarations','notifications'] LOOP
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (user_id = auth.uid())', t || '_own_select', t);
  END LOOP;
END $$;
GRANT SELECT ON public.profiles TO authenticated;
CREATE POLICY profiles_own_select ON public.profiles FOR SELECT TO authenticated USING (id = auth.uid());
GRANT SELECT ON public.merchants, public.policies TO anon, authenticated;
CREATE POLICY merchants_public_select ON public.merchants FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY policies_public_select ON public.policies FOR SELECT TO anon, authenticated USING (is_active);

-- Profil créé à l'inscription.
CREATE FUNCTION public.v1_handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles (id) VALUES (NEW.id) ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.v1_handle_new_user() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER v1_on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.v1_handle_new_user();

-- Réservation d'une lecture OCR AVANT l'appel payant : plafond global du jour ET plafond par utilisateur, atomiques.
-- Retourne 'reserved', 'global_limit' ou 'user_limit'. Jour = fuseau America/Toronto.
CREATE FUNCTION public.v1_reserve_ocr(p_user uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.v1_settings;
  today date := (now() AT TIME ZONE 'America/Toronto')::date;
  used_total integer;
  used_user integer;
BEGIN
  IF p_user IS NULL THEN RAISE EXCEPTION 'user required'; END IF;
  SELECT * INTO s FROM public.v1_settings WHERE singleton FOR UPDATE;  -- sérialise les réservations
  SELECT coalesce(sum(calls), 0) INTO used_total FROM public.ocr_usage WHERE day = today;
  IF used_total >= s.ocr_global_daily_limit THEN RETURN 'global_limit'; END IF;
  SELECT coalesce(calls, 0) INTO used_user FROM public.ocr_usage WHERE user_id = p_user AND day = today;
  IF coalesce(used_user, 0) >= s.ocr_user_daily_limit THEN RETURN 'user_limit'; END IF;
  INSERT INTO public.ocr_usage (user_id, day, calls) VALUES (p_user, today, 1)
    ON CONFLICT (user_id, day) DO UPDATE SET calls = public.ocr_usage.calls + 1;
  RETURN 'reserved';
END $$;
REVOKE ALL ON FUNCTION public.v1_reserve_ocr(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_reserve_ocr(uuid) TO service_role;

-- Wallet calculé par le serveur. Cases exclusives : chaque opportunité compte dans une seule case selon son statut.
-- « Reçu » = dernier montant déclaré par le client pour une opportunité refund_received (declaredOnly = true).
CREATE FUNCTION public.v1_wallet(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH o AS (
    SELECT o.status, o.potential_cents,
      (SELECT d.amount_cents FROM public.refund_declarations d WHERE d.opportunity_id = o.id
        ORDER BY d.declared_at DESC, d.id DESC LIMIT 1) AS declared_cents
    FROM public.opportunities o WHERE o.user_id = p_user AND p_user IS NOT NULL
  ), t AS (
    SELECT
      coalesce(sum(potential_cents) FILTER (WHERE status = 'to_confirm'), 0) AS to_confirm,
      coalesce(sum(potential_cents) FILTER (WHERE status = 'eligible'), 0) AS eligible,
      coalesce(sum(potential_cents) FILTER (WHERE status = 'claim_in_progress'), 0) AS in_progress,
      coalesce(sum(declared_cents) FILTER (WHERE status = 'refund_received'), 0) AS received
    FROM o
  )
  SELECT jsonb_build_object('toConfirmCents', to_confirm, 'eligibleCents', eligible, 'claimInProgressCents', in_progress,
    'receivedCents', received, 'potentialCents', to_confirm + eligible + in_progress, 'withdrawableCents', 0, 'declaredOnly', true)
  FROM t;
$$;
REVOKE ALL ON FUNCTION public.v1_wallet(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_wallet(uuid) TO service_role;

-- Stockage privé : tickets et preuves, chacun dans son dossier <user_id>/... (lecture et dépôt ; pas de suppression côté
-- navigateur : la suppression passe par le serveur, après la base).
INSERT INTO storage.buckets (id, name, public) VALUES ('receipts', 'receipts', false), ('proofs', 'proofs', false)
  ON CONFLICT (id) DO NOTHING;
CREATE POLICY v1_storage_own_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id IN ('receipts', 'proofs') AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY v1_storage_own_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id IN ('receipts', 'proofs') AND (storage.foldername(name))[1] = auth.uid()::text);

COMMIT;

-- DealScan V1 — Loi 25 minimum : file d'effacement des fichiers, conservation limitée au délai de l'enseigne,
-- consentements à l'inscription, export complet. Base V1 jetable uniquement. Rollback : db/v1/rollback/0002_v1_privacy.sql.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.v1_settings') IS NULL THEN
    RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0001_v1_core.sql.';
  END IF;
  IF to_regclass('public.file_deletions') IS NOT NULL THEN
    RAISE EXCEPTION 'DealScan V1 : 0002 déjà appliquée.';
  END IF;
END $$;

-- 15. Fichiers à effacer du stockage. Remplie dans la même transaction que l'effacement en base (déclencheurs),
-- vidée par le serveur après effacement réel : aucun fichier n'est oublié, même si le stockage échoue.
-- Pas de lien vers auth.users : la ligne doit survivre à la suppression du compte jusqu'à l'effacement du fichier.
CREATE TABLE public.file_deletions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bucket text NOT NULL CHECK (bucket IN ('receipts', 'proofs')),
  path text NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  UNIQUE (bucket, path)
);
ALTER TABLE public.file_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.file_deletions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.file_deletions TO service_role;

CREATE FUNCTION public.v1_queue_file_deletion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p text; b text;
BEGIN
  IF TG_TABLE_NAME = 'receipts' THEN p := OLD.storage_path; b := 'receipts';
  ELSE p := OLD.proof_path; b := 'proofs'; END IF;
  IF p IS NOT NULL THEN
    INSERT INTO public.file_deletions (bucket, path) VALUES (b, p) ON CONFLICT (bucket, path) DO NOTHING;
  END IF;
  RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.v1_queue_file_deletion() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER v1_receipts_file_deletion AFTER DELETE ON public.receipts FOR EACH ROW EXECUTE FUNCTION public.v1_queue_file_deletion();
CREATE TRIGGER v1_price_checks_file_deletion AFTER DELETE ON public.price_checks FOR EACH ROW EXECUTE FUNCTION public.v1_queue_file_deletion();
CREATE TRIGGER v1_refund_declarations_file_deletion AFTER DELETE ON public.refund_declarations FOR EACH ROW EXECUTE FUNCTION public.v1_queue_file_deletion();

-- Consentements donnés à l'inscription : le formulaire les transmet dans les métadonnées du compte ; l'heure est
-- celle de la base, jamais celle du navigateur. Absent = non donné (null).
CREATE OR REPLACE FUNCTION public.v1_handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE m jsonb := coalesce(NEW.raw_user_meta_data, '{}');
BEGIN
  INSERT INTO public.profiles (id, language, privacy_accepted_at, ocr_transfer_accepted_at)
  VALUES (
    NEW.id,
    CASE WHEN m->>'language' IN ('fr', 'en') THEN m->>'language' ELSE 'fr' END,
    CASE WHEN m->>'privacy_accepted' = 'true' THEN now() END,
    CASE WHEN m->>'ocr_transfer_accepted' = 'true' THEN now() END)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END $$;

-- Conservation : un ticket est gardé jusqu'à la date limite d'ajustement la plus tardive de ses lignes (politique
-- de l'enseigne) ; sans date limite connue, 30 jours après l'envoi. Le jour de la date limite est encore inclus.
CREATE FUNCTION public.v1_receipt_delete_after(p_receipt uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT max(w.deadline) FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.receipt_id = p_receipt),
    (SELECT (r.created_at AT TIME ZONE 'America/Toronto')::date + 30 FROM public.receipts r WHERE r.id = p_receipt));
$$;
REVOKE ALL ON FUNCTION public.v1_receipt_delete_after(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_receipt_delete_after(uuid) TO service_role;

-- Effacement des tickets échus : tout part (lecture, lignes, surveillances, prix vus, opportunités, remboursements
-- déclarés, notifications), même si une réclamation est en cours (décision du propriétaire, 19 déc. 2026).
-- Les fichiers passent dans file_deletions. Retourne le nombre de tickets effacés.
CREATE FUNCTION public.v1_purge_expired_receipts(p_today date DEFAULT NULL, p_limit integer DEFAULT 100) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  today date := coalesce(p_today, (now() AT TIME ZONE 'America/Toronto')::date);
  n integer;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN RAISE EXCEPTION 'invalid limit'; END IF;
  WITH doomed AS (
    SELECT r.id FROM public.receipts r
    WHERE public.v1_receipt_delete_after(r.id) < today
    ORDER BY r.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  ), gone AS (
    DELETE FROM public.receipts r USING doomed d WHERE r.id = d.id RETURNING r.id
  )
  SELECT count(*) INTO n FROM gone;
  IF n > 0 THEN
    INSERT INTO public.audit_log (actor_id, action, entity, details) VALUES (NULL, 'receipts.expired', 'receipt', jsonb_build_object('count', n, 'day', today));
  END IF;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.v1_purge_expired_receipts(date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_purge_expired_receipts(date, integer) TO service_role;

-- Export complet des données d'un utilisateur (droit d'accès et de portabilité).
CREATE FUNCTION public.v1_export_user(p_user uuid) RETURNS jsonb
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
    'notifications', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.notifications x WHERE x.user_id = p_user), '[]'),
    'ocr_usage', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.day) FROM public.ocr_usage x WHERE x.user_id = p_user), '[]'),
    'audit_log', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.audit_log x WHERE x.actor_id = p_user), '[]'))
  WHERE p_user IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.v1_export_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_export_user(uuid) TO service_role;

COMMIT;

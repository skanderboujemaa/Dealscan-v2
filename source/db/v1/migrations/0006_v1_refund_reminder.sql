-- DealScan V1 — rappel dans l'app après « J'ai fait la demande en magasin » :
-- « Avez-vous obtenu votre remboursement ? Oui / Non ».
-- Base V1 jetable uniquement. Rollback : db/v1/rollback/0006_v1_refund_reminder.sql.
-- Aucun planificateur, aucun worker, aucun courriel : le serveur appelle v1_refund_reminders quand le client ouvre
-- l'app ; l'heure est celle de la base (jamais celle du navigateur). Un seul rappel par demande déclarée.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.v1_declare_refund(uuid,uuid,text,integer,text)') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0005_v1_refund_declaration.sql.'; END IF;
  IF to_regprocedure('public.v1_refund_reminders(uuid)') IS NOT NULL THEN RAISE EXCEPTION 'DealScan V1 : 0006 déjà appliquée.'; END IF;
END $$;

ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('price_check_reminder', 'opportunity', 'deadline_soon', 'receipt_read', 'refund_reminder'));

-- Crée les rappels dus (demande déclarée depuis au moins 1 jour, toujours « demande faite »). Retour : nombre créé.
-- La clé de déduplication contient l'heure de la déclaration : une nouvelle demande peut donner un nouveau rappel.
CREATE FUNCTION public.v1_refund_reminders(p_user uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer;
BEGIN
  IF p_user IS NULL THEN RETURN 0; END IF;
  IF NOT coalesce((SELECT p.notifications_enabled FROM public.profiles p WHERE p.id = p_user), true) THEN RETURN 0; END IF;
  INSERT INTO public.notifications (user_id, kind, watch_id, opportunity_id, params, dedupe_key)
    SELECT o.user_id, 'refund_reminder', o.watch_id, o.id, jsonb_build_object('potentialCents', o.potential_cents),
      'refund_reminder:' || o.id::text || ':' || floor(extract(epoch FROM o.updated_at))::bigint::text
    FROM public.opportunities o
    WHERE o.user_id = p_user AND o.status = 'claim_in_progress' AND o.updated_at <= now() - interval '1 day'
  ON CONFLICT (dedupe_key) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.v1_refund_reminders(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_refund_reminders(uuid) TO service_role;

COMMIT;

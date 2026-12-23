-- Rollback de db/v1/migrations/0007_v1_store_only_reminder.sql (base V1 jetable uniquement).
-- Remet la fonction de rappel de 0006 et retire v1_answer_reminder. Aucune ligne n'est effacée : les rappels et
-- réponses déjà enregistrés restent lisibles.
BEGIN;
DROP FUNCTION IF EXISTS public.v1_answer_reminder(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.v1_refund_reminders(p_user uuid) RETURNS integer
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

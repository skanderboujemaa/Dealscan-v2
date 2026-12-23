-- DealScan V1 — remboursement en magasin uniquement : le rappel ne dépend plus d'une « demande faite ».
-- « Êtes-vous allé en magasin ? Avez-vous obtenu votre remboursement ? » : Oui, remboursé / Le magasin a refusé /
-- Pas encore. Base V1 jetable uniquement. Rollback : db/v1/rollback/0007_v1_store_only_reminder.sql.
-- Aucun planificateur, aucun worker, aucun courriel : le serveur appelle v1_refund_reminders quand le client ouvre
-- l'app ; l'heure est celle de la base. Aucune ligne existante n'est modifiée ni effacée : un ancien statut
-- « claim_in_progress » reste tel quel (l'app l'affiche comme une baisse possible, à confirmer en magasin).

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.v1_refund_reminders(uuid)') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0006_v1_refund_reminder.sql.'; END IF;
  IF to_regprocedure('public.v1_answer_reminder(uuid,uuid,text)') IS NOT NULL THEN RAISE EXCEPTION 'DealScan V1 : 0007 déjà appliquée.'; END IF;
END $$;

-- Deux rappels au plus par opportunité restée sans déclaration :
--   1) 1 jour après la première notification de baisse possible ;
--   2) 3 jours après une réponse « Pas encore » au premier rappel. Puis plus rien.
CREATE OR REPLACE FUNCTION public.v1_refund_reminders(p_user uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n1 integer; n2 integer;
BEGIN
  IF p_user IS NULL THEN RETURN 0; END IF;
  IF NOT coalesce((SELECT p.notifications_enabled FROM public.profiles p WHERE p.id = p_user), true) THEN RETURN 0; END IF;

  INSERT INTO public.notifications (user_id, kind, watch_id, opportunity_id, params, dedupe_key)
    SELECT o.user_id, 'refund_reminder', o.watch_id, o.id,
      jsonb_build_object('potentialCents', o.potential_cents, 'round', 1), 'refund_reminder:' || o.id::text || ':1'
    FROM public.opportunities o
    JOIN public.watches w ON w.id = o.watch_id AND w.status = 'active'
    WHERE o.user_id = p_user
      AND o.status IN ('to_confirm', 'eligible', 'claim_in_progress')
      AND NOT EXISTS (SELECT 1 FROM public.refund_declarations d WHERE d.opportunity_id = o.id)
      AND NOT EXISTS (SELECT 1 FROM public.notifications r WHERE r.opportunity_id = o.id AND r.kind = 'refund_reminder')
      AND EXISTS (SELECT 1 FROM public.notifications a WHERE a.opportunity_id = o.id AND a.kind = 'opportunity'
                    AND a.created_at <= now() - interval '1 day')
  ON CONFLICT (dedupe_key) DO NOTHING;
  GET DIAGNOSTICS n1 = ROW_COUNT;

  INSERT INTO public.notifications (user_id, kind, watch_id, opportunity_id, params, dedupe_key)
    SELECT o.user_id, 'refund_reminder', o.watch_id, o.id,
      jsonb_build_object('potentialCents', o.potential_cents, 'round', 2), 'refund_reminder:' || o.id::text || ':2'
    FROM public.opportunities o
    JOIN public.watches w ON w.id = o.watch_id AND w.status = 'active'
    WHERE o.user_id = p_user
      AND o.status IN ('to_confirm', 'eligible', 'claim_in_progress')
      AND NOT EXISTS (SELECT 1 FROM public.refund_declarations d WHERE d.opportunity_id = o.id)
      AND (SELECT count(*) FROM public.notifications r WHERE r.opportunity_id = o.id AND r.kind = 'refund_reminder') = 1
      AND EXISTS (SELECT 1 FROM public.notifications r WHERE r.opportunity_id = o.id AND r.kind = 'refund_reminder'
                    AND r.params->>'answer' = 'not_yet'
                    AND (r.params->>'answered_at')::timestamptz <= now() - interval '3 days')
  ON CONFLICT (dedupe_key) DO NOTHING;
  GET DIAGNOSTICS n2 = ROW_COUNT;
  RETURN n1 + n2;
END $$;
REVOKE ALL ON FUNCTION public.v1_refund_reminders(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_refund_reminders(uuid) TO service_role;

-- Réponse du client à un rappel, une seule fois. Retour : 'saved', 'unknown_reminder', 'already_answered',
-- 'invalid_answer'. « Le magasin a refusé » est ensuite déclaré par le serveur via v1_declare_refund (0005).
CREATE FUNCTION public.v1_answer_reminder(p_user uuid, p_notification uuid, p_answer text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.notifications%ROWTYPE;
BEGIN
  IF p_answer IS NULL OR p_answer NOT IN ('yes', 'refused', 'not_yet') THEN RETURN 'invalid_answer'; END IF;
  SELECT * INTO r FROM public.notifications
    WHERE id = p_notification AND user_id = p_user AND kind = 'refund_reminder' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_reminder'; END IF;
  IF r.params ? 'answer' THEN RETURN 'already_answered'; END IF;
  UPDATE public.notifications
    SET read_at = coalesce(read_at, now()),
        params = params || jsonb_build_object('answer', p_answer, 'answered_at', now())
    WHERE id = r.id;
  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
    VALUES (p_user, 'reminder.answered', 'notification', r.id, jsonb_build_object('answer', p_answer, 'opportunity', r.opportunity_id));
  RETURN 'saved';
END $$;
REVOKE ALL ON FUNCTION public.v1_answer_reminder(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_answer_reminder(uuid, uuid, text) TO service_role;

COMMIT;

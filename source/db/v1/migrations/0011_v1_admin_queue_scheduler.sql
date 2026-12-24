-- DealScan V1 — 0011 : file de correction ADMIN, notifications admin, journal d'audit, planificateur simulé, expiration.
-- L'utilisateur ne corrige jamais sa lecture : un ticket douteux entre dans la file « À corriger » ; un admin corrige.
-- Base V1 jetable uniquement. Rollback : db/v1/rollback/0011_v1_admin_queue_scheduler.sql.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.v1_correct_receipt_check(uuid,uuid,jsonb)') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0001 à 0010.'; END IF;
  IF to_regprocedure('public.v1_admin_correct_check(uuid,uuid,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'DealScan V1 : 0011 déjà appliquée.'; END IF;
END $$;

-- A1. Rôle admin : un drapeau en base, faux par défaut. Aucune fonction ne permet à un utilisateur de se l'attribuer
--     (profiles : lecture seule côté navigateur ; le serveur ne met à jour que is_member).
ALTER TABLE public.profiles ADD COLUMN is_admin boolean NOT NULL DEFAULT false;

-- A2. Notifications : « ticket à corriger » (admin) et « ticket prêt » (utilisateur, neutre, seulement si utile).
ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('price_check_reminder', 'opportunity', 'deadline_soon', 'receipt_read', 'refund_reminder', 'price_protect',
    'admin_review', 'receipt_ready'));

-- A3. Entrée d'un ticket dans la file : une notification par admin et par ticket (dans l'app, aucun courriel).
--     receipt_id : la notification disparaît avec le ticket (et donc avec le compte de l'utilisateur).
CREATE FUNCTION public.v1_notify_admins_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.notifications (user_id, kind, receipt_id, params, dedupe_key)
    SELECT p.id, 'admin_review', NEW.receipt_id, '{}'::jsonb, 'admin_review:' || NEW.receipt_id::text || ':' || p.id::text
    FROM public.profiles p WHERE p.is_admin
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.v1_notify_admins_review() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER v1_receipt_check_queued AFTER INSERT ON public.receipt_checks
  FOR EACH ROW WHEN (NEW.resolved_at IS NULL) EXECUTE FUNCTION public.v1_notify_admins_review();

-- A4. Ouverture d'un ticket par un admin : journalisée (qui, quel ticket, quand). Retour : 'logged' ou 'forbidden'.
CREATE FUNCTION public.v1_admin_log_open(p_admin uuid, p_receipt uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT coalesce((SELECT is_admin FROM public.profiles WHERE id = p_admin), false) THEN RETURN 'forbidden'; END IF;
  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
    VALUES (p_admin, 'admin.receipt_opened', 'receipt', p_receipt, '{}'::jsonb);
  RETURN 'logged';
END $$;

-- A5. Correction par un admin : même application que 0010 (valeur revalidée par le serveur, surveillances recalculées),
--     plus l'ancienne et la nouvelle valeur au journal, et une notification neutre à l'utilisateur quand le ticket est prêt
--     ET qu'au moins un article est surveillé. Retour : 'forbidden', 'unknown_check', 'already_resolved' ou 'saved'.
CREATE FUNCTION public.v1_admin_correct_check(p_admin uuid, p_check uuid, p_payload jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c public.receipt_checks;
  old_value text;
  res text;
  r public.receipts;
  watched integer;
BEGIN
  IF NOT coalesce((SELECT is_admin FROM public.profiles WHERE id = p_admin), false) THEN RETURN 'forbidden'; END IF;
  SELECT * INTO c FROM public.receipt_checks WHERE id = p_check FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_check'; END IF;
  IF c.resolved_at IS NOT NULL THEN RETURN 'already_resolved'; END IF;
  old_value := CASE c.field
    WHEN 'merchant' THEN (SELECT merchant_id::text FROM public.receipts WHERE id = c.receipt_id)
    WHEN 'purchase_date' THEN (SELECT purchase_date::text FROM public.receipts WHERE id = c.receipt_id)
    WHEN 'total' THEN (SELECT total_cents::text FROM public.receipts WHERE id = c.receipt_id)
    ELSE (SELECT sku FROM public.receipt_items WHERE id = c.item_id) END;
  res := public.v1_correct_receipt_check(c.user_id, p_check, p_payload);
  IF res <> 'saved' THEN RETURN res; END IF;
  -- L'entrée « receipt.check_resolved » écrite par 0010 est attribuée à l'admin qui a corrigé (pas à l'utilisateur).
  UPDATE public.audit_log SET actor_id = p_admin, details = details || '{"by":"admin"}'::jsonb
    WHERE id = (SELECT max(id) FROM public.audit_log WHERE action = 'receipt.check_resolved' AND entity_id = c.receipt_id);
  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
    VALUES (p_admin, 'admin.check_corrected', 'receipt', c.receipt_id,
      jsonb_build_object('check', c.id, 'field', c.field, 'code', c.code, 'read_value', c.read_value,
        'old_value', old_value, 'new_value', p_payload->>'value'));
  SELECT * INTO r FROM public.receipts WHERE id = c.receipt_id;
  SELECT count(*) INTO watched FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id
    WHERE i.receipt_id = r.id AND w.status = 'active';
  IF r.status = 'completed' AND watched > 0
     AND coalesce((SELECT notifications_enabled FROM public.profiles WHERE id = r.user_id), true) THEN
    INSERT INTO public.notifications (user_id, kind, receipt_id, params, dedupe_key)
      VALUES (r.user_id, 'receipt_ready', r.id, jsonb_build_object('watched', watched), 'receipt_ready:' || r.id::text)
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;
  -- La notification « à corriger » est lue pour tous les admins quand la file de ce ticket est vide.
  IF NOT EXISTS (SELECT 1 FROM public.receipt_checks x WHERE x.receipt_id = r.id AND x.resolved_at IS NULL) THEN
    UPDATE public.notifications SET read_at = coalesce(read_at, now()) WHERE kind = 'admin_review' AND receipt_id = r.id;
  END IF;
  RETURN 'saved';
END $$;

-- C1. Journal des exécutions du planificateur (aucune donnée personnelle : des compteurs et des codes d'erreur).
CREATE TABLE public.scheduler_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task text NOT NULL CHECK (task IN ('daily')),
  trigger text NOT NULL CHECK (trigger IN ('scheduler', 'manual')),
  day date NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  counters jsonb NOT NULL DEFAULT '{}',
  errors jsonb NOT NULL DEFAULT '[]',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE INDEX scheduler_runs_recent ON public.scheduler_runs (started_at DESC);
ALTER TABLE public.scheduler_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scheduler_runs FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.scheduler_runs TO service_role;

-- C2. Expiration à la fin de la fenêtre de politique (30/60 jours) : la surveillance s'arrête, une baisse possible
--     jamais déclarée expire, et les rappels s'arrêtent (ils ne visent que les surveillances actives et ces statuts).
--     Idempotente. Retour : { watches, opportunities }.
CREATE FUNCTION public.v1_expire_after_deadline(p_today date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE nw integer; no integer;
BEGIN
  IF p_today IS NULL THEN RAISE EXCEPTION 'day required'; END IF;
  UPDATE public.opportunities o SET status = 'expired'
    FROM public.watches w
    WHERE w.id = o.watch_id AND w.deadline IS NOT NULL AND w.deadline < p_today
      AND o.status IN ('to_confirm', 'eligible', 'claim_in_progress')
      AND NOT EXISTS (SELECT 1 FROM public.refund_declarations d WHERE d.opportunity_id = o.id);
  GET DIAGNOSTICS no = ROW_COUNT;
  UPDATE public.watches SET status = 'expired' WHERE status = 'active' AND deadline IS NOT NULL AND deadline < p_today;
  GET DIAGNOSTICS nw = ROW_COUNT;
  RETURN jsonb_build_object('watches', nw, 'opportunities', no);
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['v1_admin_log_open(uuid,uuid)', 'v1_admin_correct_check(uuid,uuid,jsonb)', 'v1_expire_after_deadline(date)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

COMMIT;

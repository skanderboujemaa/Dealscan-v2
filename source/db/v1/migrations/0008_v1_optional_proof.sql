-- DealScan V1 — la preuve d'un remboursement déclaré devient facultative.
-- Base V1 jetable uniquement. Rollback : db/v1/rollback/0008_v1_optional_proof.sql.
-- 0005 n'est pas modifiée : la fonction est remplacée ici, même signature. Le montant reste obligatoire, > 0 et
-- plafonné à ce que le client a payé pour la ligne. Une preuve fournie est revérifiée par le serveur (taille,
-- empreinte) avant l'appel, et reste effacée avec le ticket, le compte ou la file d'effacement (0002).
-- Aucune ligne existante n'est modifiée : les déclarations déjà faites avec preuve restent telles quelles.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.v1_answer_reminder(uuid,uuid,text)') IS NULL THEN RAISE EXCEPTION 'DealScan V1 : appliquer d''abord 0007_v1_store_only_reminder.sql.'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public' AND p.proname = 'v1_declare_refund' AND p.prosrc LIKE '%0008 : preuve facultative%')
    THEN RAISE EXCEPTION 'DealScan V1 : 0008 déjà appliquée.'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.v1_declare_refund(p_user uuid, p_opportunity uuid, p_status text, p_amount_cents integer, p_proof_path text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  o public.opportunities;
  w public.watches;
  max_cents bigint;
  last public.refund_declarations;
BEGIN
  IF p_user IS NULL OR p_opportunity IS NULL THEN RETURN 'unknown_opportunity'; END IF;
  SELECT * INTO o FROM public.opportunities WHERE id = p_opportunity AND user_id = p_user FOR UPDATE;
  IF NOT FOUND THEN RETURN 'unknown_opportunity'; END IF;
  IF p_status NOT IN ('claim_in_progress', 'refund_received', 'rejected') THEN RETURN 'invalid_status'; END IF;
  IF o.status NOT IN ('to_confirm', 'eligible', 'claim_in_progress', 'refund_received', 'rejected') THEN RETURN 'not_allowed'; END IF;

  IF p_status = 'refund_received' THEN
    SELECT * INTO w FROM public.watches WHERE id = o.watch_id;
    max_cents := w.paid_unit_cents::bigint * ceil(coalesce(w.quantity, 1))::bigint;
    IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN RETURN 'amount_invalid'; END IF;
    IF p_amount_cents > max_cents THEN RETURN 'amount_too_high'; END IF;
    -- 0008 : preuve facultative. Si elle est fournie, elle doit être dans le dossier du client et de l'opportunité.
    IF p_proof_path = '' THEN RETURN 'proof_invalid'; END IF;
    IF p_proof_path IS NOT NULL AND (left(p_proof_path, length(p_user::text || '/' || p_opportunity::text || '/')) <> p_user::text || '/' || p_opportunity::text || '/'
       OR p_proof_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[a-f0-9]{64}\.(jpg|png|webp|pdf)$') THEN RETURN 'proof_invalid'; END IF;
    SELECT * INTO last FROM public.refund_declarations WHERE opportunity_id = o.id ORDER BY declared_at DESC, id DESC LIMIT 1;
    -- Même montant, sans nouvelle preuve ou avec la même : rien ne change (une preuve déjà déposée reste attachée
    -- à sa déclaration et n'est pas retirée).
    IF o.status = 'refund_received' AND last.amount_cents = p_amount_cents
       AND (p_proof_path IS NULL OR last.proof_path = p_proof_path) THEN RETURN 'unchanged'; END IF;
    INSERT INTO public.refund_declarations (opportunity_id, user_id, amount_cents, proof_path)
      VALUES (o.id, p_user, p_amount_cents, p_proof_path);
  ELSE
    IF p_amount_cents IS NOT NULL OR p_proof_path IS NOT NULL THEN RETURN 'amount_invalid'; END IF;
    IF o.status = p_status THEN RETURN 'unchanged'; END IF;
  END IF;

  UPDATE public.opportunities SET status = p_status, updated_at = now() WHERE id = o.id;
  INSERT INTO public.audit_log (actor_id, action, entity, entity_id, details)
    VALUES (p_user, 'refund.declared', 'opportunity', o.id,
      jsonb_build_object('from', o.status, 'to', p_status, 'amount_cents', p_amount_cents, 'with_proof', p_proof_path IS NOT NULL));
  RETURN 'saved';
END $$;
REVOKE ALL ON FUNCTION public.v1_declare_refund(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_declare_refund(uuid, uuid, text, integer, text) TO service_role;

COMMIT;

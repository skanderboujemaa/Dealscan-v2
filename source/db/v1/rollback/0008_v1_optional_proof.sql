-- Rollback de db/v1/migrations/0008_v1_optional_proof.sql (base V1 jetable uniquement).
-- Remet la fonction de 0005 (preuve obligatoire pour une nouvelle déclaration). Aucune ligne n'est effacée : les
-- déclarations déjà faites sans preuve restent lisibles et comptées dans le Wallet.
BEGIN;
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
    IF p_proof_path IS NULL OR p_proof_path = '' THEN RETURN 'proof_required'; END IF;
    IF left(p_proof_path, length(p_user::text || '/' || p_opportunity::text || '/')) <> p_user::text || '/' || p_opportunity::text || '/'
       OR p_proof_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[a-f0-9]{64}\.(jpg|png|webp|pdf)$' THEN RETURN 'proof_invalid'; END IF;
    SELECT * INTO last FROM public.refund_declarations WHERE opportunity_id = o.id ORDER BY declared_at DESC, id DESC LIMIT 1;
    IF o.status = 'refund_received' AND last.amount_cents = p_amount_cents AND last.proof_path = p_proof_path THEN RETURN 'unchanged'; END IF;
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

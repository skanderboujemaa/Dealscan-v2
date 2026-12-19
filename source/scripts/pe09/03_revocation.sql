-- PE-08.3 DEV draft; requires RE-14. No dispatch enabled.
ALTER TABLE public.monitoring_authorizations ADD COLUMN revoked_at timestamptz,
 ADD CONSTRAINT monitoring_revocation_after_authorization CHECK (revoked_at IS NULL OR revoked_at >= authorized_at);
-- Independent minimal audit survives deletion of the original watch. No receipt or price data.
CREATE TABLE public.monitoring_revocation_audit (watch_id uuid PRIMARY KEY, user_id uuid NOT NULL, revoked_at timestamptz NOT NULL);
ALTER TABLE public.monitoring_revocation_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoring_revocation_audit FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.revoke_monitoring_pilot(p_user_id uuid,p_watch_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t timestamptz;
BEGIN
 IF p_user_id IS NULL OR p_watch_id IS NULL THEN RAISE EXCEPTION 'invalid_selection'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,2711));
 SELECT revoked_at INTO t FROM public.monitoring_authorizations WHERE watch_id=p_watch_id AND user_id=p_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'authorization_not_found'; END IF;
 IF t IS NULL THEN
  UPDATE public.monitoring_authorizations SET revoked_at=pg_catalog.clock_timestamp() WHERE watch_id=p_watch_id AND user_id=p_user_id RETURNING revoked_at INTO t;
  INSERT INTO public.monitoring_revocation_audit VALUES(p_watch_id,p_user_id,t);
 END IF;
 RETURN pg_catalog.jsonb_build_object('status','revoked','revoked_at',t,'quota_debit',0,'dispatch_allowed',false);
END $$;
REVOKE ALL ON FUNCTION public.revoke_monitoring_pilot(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.revoke_monitoring_pilot(uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.authorize_monitoring_pilot(p_user_id uuid,p_watch_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e record; q jsonb; existing public.monitoring_authorizations%ROWTYPE;
BEGIN
 IF p_user_id IS NULL OR p_watch_id IS NULL THEN RAISE EXCEPTION 'invalid_selection'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,2711));
 IF EXISTS(SELECT 1 FROM public.monitoring_revocation_audit WHERE watch_id=p_watch_id AND user_id=p_user_id) THEN RAISE EXCEPTION 'authorization_revoked'; END IF;
 -- Lock original data and context before checking exact eligibility; same order as 0027.
 PERFORM w.id FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 JOIN public.price_contexts c ON c.id=w.price_context_id
 WHERE w.id=p_watch_id AND w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 FOR UPDATE OF w,r,i,a,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'selection_not_eligible'; END IF;
 SELECT * INTO e FROM public.monitoring_eligible_candidates(p_user_id) WHERE watch_id=p_watch_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'selection_not_eligible'; END IF;
 SELECT * INTO existing FROM public.monitoring_authorizations WHERE watch_id=p_watch_id;
 IF FOUND AND (existing.user_id<>p_user_id OR existing.context_id<>e.context_id OR existing.watch_key<>e.watch_key OR existing.deadline<>e.deadline) THEN
   RAISE EXCEPTION 'authorization_changed'; END IF;
 IF existing.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'authorization_revoked'; END IF;
 -- Existing RE-12 reservation is reused; if insert fails the quota debit rolls back too.
 q := public.reserve_monitoring_selection(p_user_id,ARRAY[p_watch_id]);
 INSERT INTO public.monitoring_authorizations(watch_id,user_id,watch_key,context_id,deadline)
 VALUES(p_watch_id,p_user_id,e.watch_key,e.context_id,e.deadline) ON CONFLICT(watch_id) DO NOTHING;
 RETURN q || jsonb_build_object('status','authorized_not_collected');
END $$;
CREATE OR REPLACE FUNCTION public.monitoring_authorized_plan(p_user_id uuid)
RETURNS TABLE(watch_id uuid,context_id uuid,deadline date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT e.watch_id,e.context_id,e.deadline FROM public.monitoring_eligible_candidates(p_user_id) e
 JOIN public.monitoring_authorizations m ON m.watch_id=e.watch_id AND m.user_id=p_user_id
 AND m.watch_key=e.watch_key AND m.context_id=e.context_id AND m.deadline=e.deadline AND m.revoked_at IS NULL
$$;
CREATE OR REPLACE FUNCTION public.monitoring_pilot_state(p_user_id uuid,p_receipt_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s jsonb; candidates jsonb;
BEGIN
 s:=public.monitoring_pilot_state_v12(p_user_id,p_receipt_id);
 SELECT coalesce(jsonb_agg(j.value || jsonb_build_object(
 'selectable', (j.value->>'selectable')::boolean AND NOT EXISTS(SELECT 1 FROM public.monitoring_authorizations m WHERE m.user_id=p_user_id AND m.watch_id=(j.value->>'watchId')::uuid AND m.revoked_at IS NOT NULL) AND EXISTS(SELECT 1 FROM public.monitoring_eligible_candidates(p_user_id) e WHERE e.watch_id=(j.value->>'watchId')::uuid),
 'authorized', EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(p_user_id) p WHERE p.watch_id=(j.value->>'watchId')::uuid)
 ) ORDER BY j.ordinality),'[]'::jsonb) INTO candidates
 FROM jsonb_array_elements(s->'candidates') WITH ORDINALITY j(value,ordinality);
 RETURN s || jsonb_build_object('candidates',candidates);
END $$;

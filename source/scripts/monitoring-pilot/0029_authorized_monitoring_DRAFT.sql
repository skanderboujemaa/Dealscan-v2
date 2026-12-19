-- RE-14: isolated test database only, after 0027/0028. No paid collector enabled.
BEGIN;
CREATE TABLE public.monitoring_authorizations (
 watch_id uuid PRIMARY KEY REFERENCES public.price_watches(id) ON DELETE CASCADE,
 user_id uuid NOT NULL,
 watch_key text NOT NULL,
 context_id uuid NOT NULL REFERENCES public.price_contexts(id),
 authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deadline date NOT NULL,
 UNIQUE(user_id,watch_key),
 FOREIGN KEY(user_id,watch_key) REFERENCES public.monitoring_quota_reservations(user_id,watch_key)
);
ALTER TABLE public.monitoring_authorizations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoring_authorizations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.monitoring_authorizations TO service_role;
-- A valid candidate is bound to the current receipt item and exact commercial context.
CREATE FUNCTION public.monitoring_eligible_candidates(p_user_id uuid)
RETURNS TABLE(watch_id uuid, receipt_id uuid, item_id uuid, watch_key text, context_id uuid, deadline date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT w.id,r.id,i.id,w.watch_key,c.id,public.price_watch_deadline(r.merchant_id,w.purchase_date,c.channel)
 FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 JOIN public.price_contexts c ON c.id=w.price_context_id AND c.id=i.price_context_id AND c.product_id=i.product_id
 WHERE w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 AND r.status='completed' AND coalesce(r.duplicate_status,'') NOT IN ('certain','probable')
 AND a.is_current AND i.line_kind='product' AND i.identification_status='confirmed' AND w.identity_confirmed
 AND c.is_complete AND c.merchant_id=r.merchant_id AND c.currency=r.currency
 AND w.paid_unit_price>0 AND w.purchase_date<=(now() AT TIME ZONE 'UTC')::date
 AND public.price_watch_deadline(r.merchant_id,w.purchase_date,c.channel)>=(now() AT TIME ZONE 'UTC')::date
$$;
REVOKE ALL ON FUNCTION public.monitoring_eligible_candidates(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoring_eligible_candidates(uuid) TO service_role;
CREATE FUNCTION public.authorize_monitoring_pilot(p_user_id uuid,p_watch_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e record; q jsonb; existing public.monitoring_authorizations%ROWTYPE;
BEGIN
 IF p_user_id IS NULL OR p_watch_id IS NULL THEN RAISE EXCEPTION 'invalid_selection'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,2711));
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
 -- Existing RE-12 reservation is reused; if insert fails the quota debit rolls back too.
 q := public.reserve_monitoring_selection(p_user_id,ARRAY[p_watch_id]);
 INSERT INTO public.monitoring_authorizations(watch_id,user_id,watch_key,context_id,deadline)
 VALUES(p_watch_id,p_user_id,e.watch_key,e.context_id,e.deadline) ON CONFLICT(watch_id) DO NOTHING;
 RETURN q || jsonb_build_object('status','authorized_not_collected');
END $$;
REVOKE ALL ON FUNCTION public.authorize_monitoring_pilot(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_monitoring_pilot(uuid,uuid) TO service_role;
-- Read-only candidate list for future collector. Revalidates identity, policy and context;
-- not an authorization to dispatch a paid call. All legacy collectors remain blocked.
CREATE FUNCTION public.monitoring_authorized_plan(p_user_id uuid)
RETURNS TABLE(watch_id uuid,context_id uuid,deadline date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT e.watch_id,e.context_id,e.deadline FROM public.monitoring_eligible_candidates(p_user_id) e
 JOIN public.monitoring_authorizations m ON m.watch_id=e.watch_id AND m.user_id=p_user_id
 AND m.watch_key=e.watch_key AND m.context_id=e.context_id AND m.deadline=e.deadline
$$;
REVOKE ALL ON FUNCTION public.monitoring_authorized_plan(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoring_authorized_plan(uuid) TO service_role;
-- Extend existing state with exact-context eligibility and live authorization status.
ALTER FUNCTION public.monitoring_pilot_state(uuid,uuid) RENAME TO monitoring_pilot_state_v12;
CREATE FUNCTION public.monitoring_pilot_state(p_user_id uuid,p_receipt_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s jsonb; candidates jsonb;
BEGIN
 s:=public.monitoring_pilot_state_v12(p_user_id,p_receipt_id);
 SELECT coalesce(jsonb_agg(j.value || jsonb_build_object(
 'selectable', (j.value->>'selectable')::boolean AND EXISTS(SELECT 1 FROM public.monitoring_eligible_candidates(p_user_id) e WHERE e.watch_id=(j.value->>'watchId')::uuid),
 'authorized', EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(p_user_id) p WHERE p.watch_id=(j.value->>'watchId')::uuid)
 ) ORDER BY j.ordinality),'[]'::jsonb) INTO candidates
 FROM jsonb_array_elements(s->'candidates') WITH ORDINALITY j(value,ordinality);
 RETURN s || jsonb_build_object('candidates',candidates);
END $$;
REVOKE ALL ON FUNCTION public.monitoring_pilot_state(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoring_pilot_state(uuid,uuid) TO service_role;
COMMIT;

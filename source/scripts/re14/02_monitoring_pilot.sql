-- RE-12 isolated preview ONLY. Not registered in migration journal. No production activation.
-- Entitlements are provisioned by trusted billing/admin after verification, never by client.
CREATE TABLE public.monitoring_quota_periods (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL,
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
 granted integer NOT NULL CHECK (granted BETWEEN 0 AND 100000),
 used integer NOT NULL DEFAULT 0 CHECK (used >= 0 AND used <= granted),
 UNIQUE(user_id, starts_at)
);
CREATE INDEX monitoring_quota_period_user_idx ON public.monitoring_quota_periods(user_id, starts_at, ends_at);
CREATE TABLE public.monitoring_quota_reservations (
 user_id uuid NOT NULL,
 watch_key text NOT NULL,
 period_id uuid NOT NULL REFERENCES public.monitoring_quota_periods(id),
 reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(user_id,watch_key)
);
ALTER TABLE public.monitoring_quota_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monitoring_quota_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monitoring_quota_periods, public.monitoring_quota_reservations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.monitoring_quota_periods TO service_role;
GRANT SELECT ON public.monitoring_quota_reservations TO service_role;
-- Service-only. Caller must derive p_user_id from verified server auth, never request payload.
-- This reserves quota; does not start a price watch or call a provider.
CREATE FUNCTION public.reserve_monitoring_selection(p_user_id uuid,p_watch_ids uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p public.monitoring_quota_periods%ROWTYPE; n integer; candidates integer; fresh integer; stamp timestamptz;
BEGIN
 IF p_user_id IS NULL OR p_watch_ids IS NULL OR cardinality(p_watch_ids) NOT BETWEEN 1 AND 200 OR array_position(p_watch_ids,NULL) IS NOT NULL THEN
   RAISE EXCEPTION 'invalid_selection'; END IF;
 -- Serialize across periods and repeated requests by same user.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 2711));
 stamp := clock_timestamp();
 SELECT count(*) INTO n FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp;
 IF n<>1 THEN RAISE EXCEPTION 'missing_or_overlapping_quota'; END IF;
 SELECT * INTO STRICT p FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp FOR UPDATE;
 SELECT count(DISTINCT id) INTO n FROM unnest(p_watch_ids) AS t(id);
 -- Lock the selected watch, receipt and current line; no other user's rows are eligible.
 PERFORM w.id FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 WHERE w.id=ANY(p_watch_ids) AND w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 AND r.status='completed' AND coalesce(r.duplicate_status,'') NOT IN ('certain','probable')
 AND a.is_current AND i.line_kind='product' AND i.identification_status='confirmed' AND w.identity_confirmed
 AND w.paid_unit_price>0 AND w.purchase_date<= (stamp AT TIME ZONE 'UTC')::date
 AND public.price_watch_deadline(r.merchant_id,w.purchase_date,NULL)>= (stamp AT TIME ZONE 'UTC')::date
 ORDER BY w.id FOR UPDATE OF w,r,i,a;
 GET DIAGNOSTICS candidates=ROW_COUNT;
 IF candidates<>n THEN RAISE EXCEPTION 'selection_not_eligible'; END IF;
 SELECT count(*) INTO fresh FROM public.price_watches w WHERE w.id=ANY(p_watch_ids)
 AND NOT EXISTS (SELECT 1 FROM public.monitoring_quota_reservations q WHERE q.user_id=p_user_id AND q.watch_key=w.watch_key);
 IF fresh>p.granted-p.used THEN RAISE EXCEPTION 'insufficient_quota'; END IF;
 INSERT INTO public.monitoring_quota_reservations(user_id,watch_key,period_id)
 SELECT p_user_id,w.watch_key,p.id FROM public.price_watches w WHERE w.id=ANY(p_watch_ids)
 ON CONFLICT(user_id,watch_key) DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>fresh THEN RAISE EXCEPTION 'reservation_conflict'; END IF;
 UPDATE public.monitoring_quota_periods SET used=used+n WHERE id=p.id;
 RETURN jsonb_build_object('reserved',n,'remaining',p.granted-p.used-n,'periodEndsAt',p.ends_at,'status','reserved_not_activated');
END $$;
REVOKE ALL ON FUNCTION public.reserve_monitoring_selection(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_monitoring_selection(uuid,uuid[]) TO service_role;
-- Preview state, restricted to service role; current user derived from verified authentication.
CREATE FUNCTION public.monitoring_pilot_state(p_user_id uuid,p_receipt_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p public.monitoring_quota_periods%ROWTYPE; n integer; stamp timestamptz; candidates jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.receipts WHERE id=p_receipt_id AND user_id=p_user_id) THEN
   RAISE EXCEPTION 'receipt_not_found'; END IF;
 stamp := clock_timestamp();
 SELECT count(*) INTO n FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp;
 IF n=1 THEN SELECT * INTO p FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('itemId',i.id,'watchId',w.id,
   'selectable',coalesce(r.status='completed' AND coalesce(r.duplicate_status,'') NOT IN ('certain','probable')
   AND i.identification_status='confirmed' AND w.identity_confirmed AND w.paid_unit_price>0
   AND w.purchase_date<=(stamp AT TIME ZONE 'UTC')::date
   AND public.price_watch_deadline(r.merchant_id,w.purchase_date,NULL)>=(stamp AT TIME ZONE 'UTC')::date,false),
   'reserved',EXISTS(SELECT 1 FROM public.monitoring_quota_reservations q WHERE q.user_id=p_user_id AND q.watch_key=w.watch_key)) ORDER BY i.line_number), '[]'::jsonb)
 INTO candidates
 FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 WHERE w.receipt_id=p_receipt_id AND w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 AND a.is_current AND i.line_kind='product';
 RETURN jsonb_build_object('remaining',CASE WHEN n=1 THEN p.granted-p.used END,'granted',CASE WHEN n=1 THEN p.granted END,'candidates',candidates);
END $$;
REVOKE ALL ON FUNCTION public.monitoring_pilot_state(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.monitoring_pilot_state(uuid,uuid) TO service_role;
-- RE-13: ISOLATED TEST DATABASE ONLY. Apply after draft 0027, never in production.
-- No mass update, no Wallet mutation. Old watches remain unchanged until explicitly reprocessed.
-- New candidates are inert, including after a scheduler updates purchase_date to itself.
CREATE OR REPLACE FUNCTION public.set_price_watch_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE d date;
BEGIN
 SELECT public.price_watch_deadline(r.merchant_id,NEW.purchase_date,c.channel) INTO d
 FROM public.receipts r LEFT JOIN public.price_contexts c ON c.id=NEW.price_context_id WHERE r.id=NEW.receipt_id;
 NEW.watch_until := coalesce(d,NEW.purchase_date);
 IF d IS NULL THEN NEW.status := 'policy_unknown';
 ELSIF d < (clock_timestamp() AT TIME ZONE 'UTC')::date THEN NEW.status := 'expired';
 ELSE NEW.status := 'not_monitored'; END IF;
 -- Pilot never activates a live watch. Reservations are independent of watch status.
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.set_price_watch_policy() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_price_watch_policy() TO service_role;
-- RE-14: isolated test database only, after 0027/0028. No paid collector enabled.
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

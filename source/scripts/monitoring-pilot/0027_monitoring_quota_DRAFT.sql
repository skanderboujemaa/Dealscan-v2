-- RE-12 isolated preview ONLY. Not registered in migration journal. No production activation.
-- Entitlements are provisioned by trusted billing/admin after verification, never by client.
BEGIN;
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
COMMIT;

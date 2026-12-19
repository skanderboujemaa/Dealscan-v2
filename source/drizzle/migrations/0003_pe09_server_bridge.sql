-- DEV draft only. Apply after RE-14 and shadow_base.sql in a disposable database.
-- No direct shadow access by application roles, even if default privileges differ.
REVOKE ALL ON SCHEMA dealscan_pe_shadow FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA dealscan_pe_shadow FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA dealscan_pe_shadow FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.dealscan_pe_admission_snapshot(p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
WITH plan AS MATERIALIZED (
 SELECT e.watch_id,e.context_id,e.deadline FROM public.monitoring_authorized_plan(p_user_id) e
 WHERE p_user_id IS NOT NULL
), rows AS (
 SELECT e.watch_id,e.context_id,e.deadline,w.user_id,w.receipt_id,w.receipt_item_id,
 w.status,w.purchase_date,w.paid_unit_price::text AS paid_unit_price,i.quantity::text AS quantity,
 c.country,c.currency,c.product_id,c.merchant_id,c.variant_key,c.zone_key,c.channel,c.seller,c.context_key,m.official_domain
 FROM plan e JOIN public.price_watches w ON w.id=e.watch_id AND w.user_id=p_user_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.user_id=w.user_id AND i.receipt_id=w.receipt_id
 JOIN public.price_contexts c ON c.id=e.context_id AND c.id=w.price_context_id AND c.id=i.price_context_id
 JOIN public.merchants m ON m.id=c.merchant_id WHERE c.is_complete
)
SELECT jsonb_build_object('plan',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.watch_id) FROM plan p),'[]'::jsonb),
 'rows',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.watch_id) FROM rows r),'[]'::jsonb),
 'today',(statement_timestamp() AT TIME ZONE 'UTC')::date,
 'complete',p_user_id IS NOT NULL AND (SELECT count(*) FROM plan)=(SELECT count(*) FROM rows),
 'dispatch_allowed',false);
$$;
REVOKE ALL ON FUNCTION public.dealscan_pe_admission_snapshot(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.dealscan_pe_admission_snapshot(uuid) TO service_role;
-- Read-only budget view, restricted to watches still in the authoritative plan.
CREATE FUNCTION public.dealscan_pe_budget_snapshot(p_user_id uuid)
RETURNS TABLE(watch_id uuid,cap_microcad bigint,used_microcad bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT b.watch_id,b.cap_microcad,b.used_microcad
 FROM public.monitoring_authorized_plan(p_user_id) e
 JOIN dealscan_pe_shadow.watch_budget b ON b.watch_id=e.watch_id
 WHERE p_user_id IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.dealscan_pe_budget_snapshot(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.dealscan_pe_budget_snapshot(uuid) TO service_role;

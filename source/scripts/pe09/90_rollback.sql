-- Point de restauration PE-09 (copie DEV). À appliquer comme nouvelle migration, jamais automatiquement.
-- Rétablit les trois fonctions RE-14 d'avant 03_revocation, puis retire les ajouts PE-09.
-- Supprime la colonne revoked_at et le journal des révocations : toute révocation enregistrée serait perdue.
CREATE OR REPLACE FUNCTION public.authorize_monitoring_pilot(p_user_id uuid, p_watch_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE e record; q jsonb; existing public.monitoring_authorizations%ROWTYPE;
BEGIN
 IF p_user_id IS NULL OR p_watch_id IS NULL THEN RAISE EXCEPTION 'invalid_selection'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,2711));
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
 q := public.reserve_monitoring_selection(p_user_id,ARRAY[p_watch_id]);
 INSERT INTO public.monitoring_authorizations(watch_id,user_id,watch_key,context_id,deadline)
 VALUES(p_watch_id,p_user_id,e.watch_key,e.context_id,e.deadline) ON CONFLICT(watch_id) DO NOTHING;
 RETURN q || jsonb_build_object('status','authorized_not_collected');
END $function$;
CREATE OR REPLACE FUNCTION public.monitoring_authorized_plan(p_user_id uuid)
RETURNS TABLE(watch_id uuid, context_id uuid, deadline date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
 SELECT e.watch_id,e.context_id,e.deadline FROM public.monitoring_eligible_candidates(p_user_id) e
 JOIN public.monitoring_authorizations m ON m.watch_id=e.watch_id AND m.user_id=p_user_id
 AND m.watch_key=e.watch_key AND m.context_id=e.context_id AND m.deadline=e.deadline
$function$;
CREATE OR REPLACE FUNCTION public.monitoring_pilot_state(p_user_id uuid, p_receipt_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE s jsonb; candidates jsonb;
BEGIN
 s:=public.monitoring_pilot_state_v12(p_user_id,p_receipt_id);
 SELECT coalesce(jsonb_agg(j.value || jsonb_build_object(
 'selectable', (j.value->>'selectable')::boolean AND EXISTS(SELECT 1 FROM public.monitoring_eligible_candidates(p_user_id) e WHERE e.watch_id=(j.value->>'watchId')::uuid),
 'authorized', EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(p_user_id) p WHERE p.watch_id=(j.value->>'watchId')::uuid)
 ) ORDER BY j.ordinality),'[]'::jsonb) INTO candidates
 FROM jsonb_array_elements(s->'candidates') WITH ORDINALITY j(value,ordinality);
 RETURN s || jsonb_build_object('candidates',candidates);
END $function$;
DROP FUNCTION IF EXISTS public.revoke_monitoring_pilot(uuid,uuid);
DROP FUNCTION IF EXISTS public.dealscan_pe_budget_snapshot(uuid);
DROP FUNCTION IF EXISTS public.dealscan_pe_admission_snapshot(uuid);
DROP TABLE IF EXISTS public.monitoring_revocation_audit;
ALTER TABLE public.monitoring_authorizations DROP CONSTRAINT IF EXISTS monitoring_revocation_after_authorization, DROP COLUMN IF EXISTS revoked_at;
DROP SCHEMA IF EXISTS dealscan_pe_shadow CASCADE;

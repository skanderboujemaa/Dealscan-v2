-- X1 0027: protect cross-user use of an existing exact-context daily collection.
-- No activation, provider call, pricing change, or entitlement grant.
BEGIN;
CREATE FUNCTION public.ds_x1_sharing_allowed(p_provider text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce(p_provider='bluecart_walmart_ca' AND EXISTS(
  SELECT 1 FROM public.launch_pilot_control c
  WHERE c.singleton AND c.enabled AND c.collection_enabled AND c.collection_publish
    AND c.collection_expires_at>clock_timestamp()
    AND nullif(btrim(c.collection_internal_rights_ref),'') IS NOT NULL
 ) AND EXISTS(SELECT 1 FROM public.engine_controls e WHERE e.engine_key='pricing_scope'
   AND e.details->'commercial_sharing'='true'::jsonb)
 AND EXISTS(SELECT 1 FROM public.launch_user_display_rights r WHERE r.provider=p_provider
   AND nullif(btrim(r.evidence_ref),'') IS NOT NULL AND r.valid_until>clock_timestamp()),false)
$$;
CREATE FUNCTION public.ds_x1_task_sharing_allowed(p_task uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS(SELECT 1 FROM public.price_collection_tasks t WHERE t.id=p_task AND
  (public.ds_x1_sharing_allowed(t.provider) OR NOT EXISTS(
   SELECT 1 FROM public.pe22_task_watch_bindings b WHERE b.task_id=t.id
   AND b.user_id IS DISTINCT FROM (SELECT a.user_id FROM public.pe22_task_watch_bindings a WHERE a.task_id=t.id ORDER BY a.watch_id LIMIT 1))))
$$;
REVOKE ALL ON FUNCTION public.ds_x1_sharing_allowed(text),public.ds_x1_task_sharing_allowed(uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Preserve exact original definitions; fail closed if a different schema is installed.
DO $x27$
DECLARE r record; d text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
 ('public.ds_walmart_prepare(text,timestamptz,integer)',
  $a$WHERE pw.id<>w.id AND pw.identity_confirmed$a$,
  $b$WHERE pw.id<>w.id AND (pw.user_id=w.user_id OR public.ds_x1_sharing_allowed('bluecart_walmart_ca'))
   AND EXISTS(SELECT 1 FROM public.monitoring_authorizations ma WHERE ma.watch_id=pw.id AND ma.user_id=pw.user_id AND ma.revoked_at IS NULL
    AND ma.authorized_at>=coalesce((SELECT nullif(e.details->>'authorized_since','')::timestamptz FROM public.engine_controls e WHERE e.engine_key='launch_collection'),'-infinity'::timestamptz))
   AND pw.identity_confirmed$b$),
 ('public.pe22_dispatch(uuid,text,integer)',
  $a$IF NOT FOUND THEN RETURN false; END IF;
 IF t.provider<>$a$,
  $b$IF NOT FOUND THEN RETURN false; END IF;
 IF NOT public.ds_x1_task_sharing_allowed(p_task) THEN RETURN false; END IF;
 IF t.provider<>$b$),
 ('public.launch_publish_reviewed(uuid,integer,uuid,jsonb)',
  $a$FOR u IN SELECT DISTINCT user_id FROM public.pe22_task_watch_bindings WHERE task_id=p_task ORDER BY user_id LOOP$a$,
  $b$IF NOT public.ds_x1_task_sharing_allowed(p_task) THEN RETURN NULL; END IF;
 FOR u IN SELECT DISTINCT user_id FROM public.pe22_task_watch_bindings WHERE task_id=p_task ORDER BY user_id LOOP$b$),
 ('public.launch_open_opportunity(uuid,uuid)',
  $a$IF NOT EXISTS(SELECT 1 FROM public.launch_user_display_rights a WHERE a.provider=j.evidence->>'provider'$a$,
  $b$IF NOT public.ds_x1_task_sharing_allowed(j.task_id) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.launch_user_display_rights a WHERE a.provider=j.evidence->>'provider'$b$)
 ) AS v(fn,old,new) LOOP
  d:=pg_catalog.pg_get_functiondef(r.fn::regprocedure);
  IF (length(d)-length(replace(d,r.old,'')))/length(r.old)<>1 OR strpos(d,r.new)>0 THEN RAISE EXCEPTION 'X1 0027 unexpected definition: %',r.fn; END IF;
  EXECUTE replace(d,r.old,r.new);
 END LOOP;
END $x27$;
-- Read-only accounting: bound watches are not proof of actual price delivery.
CREATE FUNCTION public.ds_x1_mutualization_summary(p_cycle date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH tasks AS MATERIALIZED(SELECT id,provider FROM public.price_collection_tasks WHERE cycle=p_cycle),
 bindings AS (SELECT b.task_id,count(*) AS watches,count(DISTINCT b.user_id) AS users FROM public.pe22_task_watch_bindings b JOIN tasks t ON t.id=b.task_id GROUP BY b.task_id),
 dispatch AS (SELECT d.task_id,count(*) AS attempts,count(*) FILTER (WHERE d.state='settled' AND d.charged IS NOT NULL) AS settled,
 count(*) FILTER (WHERE d.state<>'settled' OR d.charged IS NULL) AS unresolved,
 sum(d.charged) FILTER (WHERE d.state='settled' AND d.charged IS NOT NULL) AS credits
 FROM public.pe22_dispatches d JOIN tasks t ON t.id=d.task_id GROUP BY d.task_id),
 per_provider AS (SELECT t.provider,count(*) AS tasks,coalesce(sum(b.watches),0) AS bound_watches,
 coalesce(sum(b.users),0) AS user_task_links,coalesce(sum(greatest(b.watches-1,0)),0) AS theoretical_avoided,
 coalesce(sum(d.attempts),0) AS dispatches,coalesce(sum(d.settled),0) AS settled_dispatches,
 coalesce(sum(d.unresolved),0) AS unresolved_dispatches,coalesce(sum(d.credits),0) AS known_credits
 FROM tasks t LEFT JOIN bindings b ON b.task_id=t.id LEFT JOIN dispatch d ON d.task_id=t.id GROUP BY t.provider)
 SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.provider),'[]'::jsonb) FROM per_provider p
$$;
REVOKE ALL ON FUNCTION public.ds_x1_mutualization_summary(date) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_x1_mutualization_summary(date) TO service_role;
COMMIT;

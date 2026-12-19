BEGIN;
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
  IF (length(d)-length(replace(d,r.new,'')))/length(r.new)<>1 THEN RAISE EXCEPTION 'X1 0027 unexpected definition: %',r.fn; END IF;
  EXECUTE replace(d,r.new,r.old);
 END LOOP;
END $x27$;
DROP FUNCTION public.ds_x1_mutualization_summary(date);
DROP FUNCTION public.ds_x1_task_sharing_allowed(uuid);
DROP FUNCTION public.ds_x1_sharing_allowed(text);
COMMIT;

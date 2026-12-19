-- Les fonctions du relevé (0010) et de la publication lisent désormais le contexte d'observation du prix, distinct du contexte d'achat.
-- Sans lien d'observation, le contexte d'achat reste utilisé : comportement inchangé. L'autorisation de l'utilisateur reste rattachée à l'achat.
CREATE FUNCTION public.ds_watch_observation_context(p_watch uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $h$
 SELECT coalesce((SELECT l.observation_context_id FROM public.watch_observation_links l WHERE l.watch_id=w.id),w.price_context_id) FROM public.price_watches w WHERE w.id=p_watch
$h$;
REVOKE ALL ON FUNCTION public.ds_watch_observation_context(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION pg_temp.mm_swap(p_reverse boolean) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r record; def text; a text; b text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.ds_walmart_prepare(text,timestamptz,integer)',$a$SELECT * INTO c FROM public.price_contexts WHERE id=w.price_context_id;$a$,$b$SELECT * INTO c FROM public.price_contexts WHERE id=public.ds_watch_observation_context(w.id);$b$),
  ('public.pe22_task_authorized(uuid)',$a$JOIN public.price_contexts c ON c.id=p.context_id$a$,$b$JOIN public.price_contexts c ON c.id=public.ds_watch_observation_context(p.watch_id)$b$),
  ('public.pe22_task_authorized(uuid)',$a$AND p.context_id=b.context_id AND$a$,$b$AND c.id=b.context_id AND$b$),
  ('public.launch_publish_reviewed(uuid,integer,uuid,jsonb)',$a$a.watch_id=b.watch_id AND a.context_id=p_context$a$,$b$a.watch_id=b.watch_id AND public.ds_watch_observation_context(a.watch_id)=p_context$b$),
  ('public.launch_open_opportunity(uuid,uuid)',$a$b.context_id=w.price_context_id AND a.watch_id=w.id$a$,$b$b.context_id=public.ds_watch_observation_context(w.id) AND a.watch_id=w.id$b$),
  ('public.launch_open_opportunity(uuid,uuid)',$a$WHERE id=w.price_context_id FOR SHARE$a$,$b$WHERE id=public.ds_watch_observation_context(w.id) FOR SHARE$b$)
 ) v(fn,frag_old,frag_new) LOOP
  a:=CASE WHEN p_reverse THEN r.frag_new ELSE r.frag_old END; b:=CASE WHEN p_reverse THEN r.frag_old ELSE r.frag_new END;
  def:=pg_get_functiondef(r.fn::regprocedure);
  IF (length(def)-length(replace(def,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'fragment introuvable ou ambigu dans % : %',r.fn,a; END IF;
  EXECUTE replace(def,a,b);
 END LOOP;
END $f$;

CREATE TEMP TABLE mm_before ON COMMIT DROP AS SELECT p.oid AS fn,md5(pg_get_functiondef(p.oid)) AS h FROM pg_proc p
 WHERE p.oid IN ('public.ds_walmart_prepare(text,timestamptz,integer)'::regprocedure,'public.pe22_task_authorized(uuid)'::regprocedure,'public.launch_publish_reviewed(uuid,integer,uuid,jsonb)'::regprocedure,'public.launch_open_opportunity(uuid,uuid)'::regprocedure);

-- Installation, retour arrière, contrôle que les quatre fonctions sont revenues à l'identique, puis réinstallation.
DO $t$ BEGIN
 PERFORM pg_temp.mm_swap(false);
 IF NOT EXISTS(SELECT 1 FROM mm_before b WHERE b.h<>md5(pg_get_functiondef(b.fn))) THEN RAISE EXCEPTION 'installation sans effet'; END IF;
 PERFORM pg_temp.mm_swap(true);
 IF (SELECT count(*) FROM mm_before)<>4 OR EXISTS(SELECT 1 FROM mm_before b WHERE b.h<>md5(pg_get_functiondef(b.fn))) THEN RAISE EXCEPTION 'retour arrière non identique'; END IF;
 PERFORM pg_temp.mm_swap(false);
END $t$;
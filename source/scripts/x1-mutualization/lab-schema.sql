-- Isolated fixture: table shapes and patch anchors, not full production schema.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE TABLE public.launch_pilot_control(singleton boolean PRIMARY KEY,enabled boolean,collection_enabled boolean,collection_publish boolean,collection_expires_at timestamptz,collection_internal_rights_ref text);
INSERT INTO public.launch_pilot_control VALUES(true,true,true,true,clock_timestamp()+interval '1 day','lab-only');
CREATE TABLE public.engine_controls(engine_key text PRIMARY KEY,details jsonb);
INSERT INTO public.engine_controls VALUES('pricing_scope','{"commercial_sharing":false}'),('launch_collection','{}');
CREATE TABLE public.launch_user_display_rights(provider text PRIMARY KEY,evidence_ref text,valid_until timestamptz);
CREATE TABLE public.price_collection_tasks(id uuid PRIMARY KEY,cycle date NOT NULL,collection_key text NOT NULL,provider text NOT NULL,UNIQUE(cycle,collection_key));
CREATE TABLE public.pe22_task_watch_bindings(task_id uuid REFERENCES public.price_collection_tasks(id),user_id uuid NOT NULL,watch_id uuid NOT NULL,context_id uuid NOT NULL,PRIMARY KEY(task_id,watch_id));
CREATE TABLE public.pe22_dispatches(task_id uuid REFERENCES public.price_collection_tasks(id),attempt integer,state text,charged numeric,PRIMARY KEY(task_id,attempt));
CREATE TABLE public.price_watches(id uuid PRIMARY KEY,user_id uuid,identity_confirmed boolean);
CREATE TABLE public.monitoring_authorizations(watch_id uuid,user_id uuid,revoked_at timestamptz,authorized_at timestamptz);
CREATE TABLE public.launch_publication_journal(task_id uuid,evidence jsonb);
-- Minimal callable fixtures preserve exact anchor strings. Full DEV functions are not installed here.
CREATE FUNCTION public.ds_walmart_prepare(p_worker text,p_started timestamptz,p_remaining integer) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE w public.price_watches%ROWTYPE; n int;
BEGIN
 SELECT * INTO w FROM public.price_watches ORDER BY id LIMIT 1;
 SELECT count(*) INTO n FROM public.price_watches pw
 WHERE pw.id<>w.id AND pw.identity_confirmed;
 RETURN jsonb_build_object('extra',n);
END $$;
CREATE FUNCTION public.pe22_dispatch(p_task uuid,p_worker text,p_attempt integer) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE t public.price_collection_tasks%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 IF t.provider<>'bluecart_walmart_ca' THEN RETURN false; END IF;
 RETURN true;
END $$;
CREATE FUNCTION public.launch_publish_reviewed(p_task uuid,p_attempt integer,p_context uuid,p_proof jsonb) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE u uuid;
BEGIN
 FOR u IN SELECT DISTINCT user_id FROM public.pe22_task_watch_bindings WHERE task_id=p_task ORDER BY user_id LOOP
 NULL; END LOOP;
 RETURN p_task;
END $$;
CREATE FUNCTION public.launch_open_opportunity(p_observation uuid,p_watch uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE j public.launch_publication_journal%ROWTYPE;
BEGIN
 SELECT * INTO j FROM public.launch_publication_journal WHERE task_id=p_observation;
 IF NOT EXISTS(SELECT 1 FROM public.launch_user_display_rights a WHERE a.provider=j.evidence->>'provider' AND a.valid_until>clock_timestamp()) THEN RETURN NULL; END IF;
 RETURN p_watch;
END $$;
CREATE TABLE public.x27_original AS SELECT oid::regprocedure::text AS fn,md5(pg_get_functiondef(oid)) AS digest FROM pg_proc WHERE oid IN ('public.ds_walmart_prepare(text,timestamptz,integer)'::regprocedure,'public.pe22_dispatch(uuid,text,integer)'::regprocedure,'public.launch_publish_reviewed(uuid,integer,uuid,jsonb)'::regprocedure,'public.launch_open_opportunity(uuid,uuid)'::regprocedure);

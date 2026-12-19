-- Candidate: independent free identification queue. Activation of cron is explicit.
CREATE TABLE public.ds_identity_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), analysis_id uuid NOT NULL REFERENCES public.receipt_analyses(id) ON DELETE CASCADE,
 receipt_id uuid NOT NULL REFERENCES public.receipts(id) ON DELETE CASCADE, reference text NOT NULL CHECK(reference<>''),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','retry','done','dead')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 4),
 available_at timestamptz NOT NULL DEFAULT now(), lease_token uuid, lease_until timestamptz,
 last_error text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(analysis_id,reference), CHECK((state='running')=(lease_token IS NOT NULL AND lease_until IS NOT NULL))
);
CREATE INDEX ds_identity_jobs_due ON public.ds_identity_jobs(state,available_at,created_at);
CREATE TABLE public.ds_identity_wakeups(token uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.ds_identity_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ds_identity_wakeups ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ds_identity_jobs,public.ds_identity_wakeups FROM PUBLIC,anon,authenticated;
-- Existing completed analysis only; no OCR and no fabricated receipts.
CREATE FUNCTION public.ds_identity_enqueue(p_analysis uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 INSERT INTO public.ds_identity_jobs(analysis_id,receipt_id,reference)
 SELECT DISTINCT a.id,a.receipt_id,regexp_replace(coalesce(nullif(i.upc,''),nullif(i.ean,''),i.merchant_reference),'\s','','g')
 FROM public.receipt_analyses a JOIN public.receipts r ON r.id=a.receipt_id AND r.user_id=a.user_id
 JOIN public.receipt_items i ON i.analysis_id=a.id AND i.receipt_id=r.id AND i.user_id=r.user_id
 WHERE a.id=p_analysis AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.merchant_id IS NOT NULL
 AND i.line_kind='product' AND nullif(regexp_replace(coalesce(nullif(i.upc,''),nullif(i.ean,''),i.merchant_reference),'\s','','g'),'') IS NOT NULL
 ON CONFLICT(analysis_id,reference) DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n;
END $$;
CREATE FUNCTION public.ds_identity_enqueue_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN IF NEW.status='completed' AND NEW.is_current THEN PERFORM public.ds_identity_enqueue(NEW.id); END IF; RETURN NEW; END $$;
CREATE TRIGGER ds_identity_on_read AFTER INSERT OR UPDATE OF status,is_current ON public.receipt_analyses FOR EACH ROW EXECUTE FUNCTION public.ds_identity_enqueue_trigger();
-- Global serialization deliberately conservative: protects the existing shared alias writes.
CREATE FUNCTION public.ds_identity_claim() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.ds_identity_jobs%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(91202721);
 UPDATE public.ds_identity_jobs SET state=CASE WHEN attempts>=4 THEN 'dead' ELSE 'retry' END,lease_token=NULL,lease_until=NULL,available_at=now()+interval '30 seconds',last_error='lease_expired',updated_at=now() WHERE state='running' AND lease_until<=now();
 IF EXISTS(SELECT 1 FROM public.ds_identity_jobs WHERE state='running') THEN RETURN NULL; END IF;
 UPDATE public.ds_identity_jobs q SET state='dead',last_error='analysis_not_current',updated_at=now() WHERE q.state IN ('queued','retry') AND NOT EXISTS(SELECT 1 FROM public.receipt_analyses a JOIN public.receipts r ON r.id=a.receipt_id WHERE a.id=q.analysis_id AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL);
 SELECT q.* INTO j FROM public.ds_identity_jobs q WHERE q.state IN ('queued','retry') AND q.available_at<=now() AND q.attempts<4 ORDER BY q.available_at,q.created_at,q.id LIMIT 1 FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE public.ds_identity_jobs SET state='running',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '3 minutes',updated_at=now() WHERE id=j.id RETURNING * INTO j;
 RETURN to_jsonb(j);
END $$;
CREATE FUNCTION public.ds_identity_finish(p_id uuid,p_token uuid,p_ok boolean,p_error text DEFAULT NULL) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.ds_identity_jobs SET state=CASE WHEN p_ok THEN 'done' WHEN attempts>=4 THEN 'dead' ELSE 'retry' END,
 available_at=now()+make_interval(secs=>30*(2^least(attempts,4))::integer),lease_token=NULL,lease_until=NULL,
 last_error=CASE WHEN p_ok THEN NULL ELSE left(coalesce(p_error,'worker_error'),120) END,updated_at=now()
 WHERE id=p_id AND state='running' AND lease_token=p_token AND lease_until>now(); RETURN FOUND;
END $$;
CREATE FUNCTION public.ds_identity_consume_wake(p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN DELETE FROM public.ds_identity_wakeups WHERE token=p_token AND created_at>now()-interval '2 minutes'; RETURN FOUND; END $$;
CREATE FUNCTION public.ds_identity_wake() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE base text; tok uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(91202722);
 DELETE FROM public.ds_identity_wakeups WHERE created_at<=now()-interval '2 minutes';
 IF EXISTS(SELECT 1 FROM public.ds_identity_wakeups) OR EXISTS(SELECT 1 FROM public.ds_identity_jobs WHERE state='running' AND lease_until>now()) THEN RETURN 0; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ds_identity_jobs WHERE (state IN ('queued','retry') AND available_at<=now()) OR (state='running' AND lease_until<=now())) THEN RETURN 0; END IF;
 SELECT details->>'origin' INTO base FROM public.engine_controls WHERE engine_key='launch_collection';
 IF base IS NULL OR base !~ '^https://[a-z0-9-]+\.lovable\.app$' THEN RETURN 0; END IF;
 INSERT INTO public.ds_identity_wakeups DEFAULT VALUES RETURNING token INTO tok;
 PERFORM net.http_post(url:=base||'/api/public/jobs/process-receipts',body:=jsonb_build_object('identityToken',tok),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=120000);
 RETURN 1;
END $$;
REVOKE ALL ON FUNCTION public.ds_identity_enqueue(uuid),public.ds_identity_enqueue_trigger(),public.ds_identity_claim(),public.ds_identity_finish(uuid,uuid,boolean,text),public.ds_identity_consume_wake(uuid),public.ds_identity_wake() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ds_identity_enqueue(uuid),public.ds_identity_claim(),public.ds_identity_finish(uuid,uuid,boolean,text),public.ds_identity_consume_wake(uuid),public.ds_identity_wake() TO service_role;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sandbox_exec') THEN
 REVOKE ALL ON public.ds_identity_jobs,public.ds_identity_wakeups FROM sandbox_exec;
 REVOKE ALL ON FUNCTION public.ds_identity_enqueue(uuid),public.ds_identity_enqueue_trigger(),public.ds_identity_claim(),public.ds_identity_finish(uuid,uuid,boolean,text),public.ds_identity_consume_wake(uuid),public.ds_identity_wake() FROM sandbox_exec;
END IF; END $$;

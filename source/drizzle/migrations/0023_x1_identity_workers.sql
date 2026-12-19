-- X1 0023. Install only after stopping and draining the old worker. No activation on install.
BEGIN;
SELECT pg_advisory_xact_lock(91202721);
SELECT pg_advisory_xact_lock(91202722);
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM public.ds_identity_jobs WHERE state='running') THEN
  RAISE EXCEPTION 'x1_0023_requires_drained_identity_workers';
 END IF;
END $$;
CREATE TABLE public.ds_x1_identity_control (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 mode text NOT NULL DEFAULT 'paused' CHECK(mode IN ('paused','serial','parallel_local'))
);
INSERT INTO public.ds_x1_identity_control DEFAULT VALUES;
ALTER TABLE public.ds_x1_identity_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ds_x1_identity_control FROM PUBLIC,anon,authenticated,service_role;
-- Old wake tokens cannot start the old worker after the upgrade.
DELETE FROM public.ds_identity_wakeups;
CREATE OR REPLACE FUNCTION public.ds_identity_claim() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN RETURN NULL; END $$;
-- Owner-only explicit mode changes. A running or pending request prevents a transition.
CREATE FUNCTION public.ds_x1_identity_set_mode(p_mode text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_mode IS NULL OR p_mode NOT IN ('paused','serial','parallel_local') THEN RAISE EXCEPTION 'invalid_identity_mode'; END IF;
 PERFORM pg_advisory_xact_lock(91202721);
 IF p_mode <> 'paused' AND (EXISTS(SELECT 1 FROM public.ds_identity_jobs WHERE state='running') OR EXISTS(SELECT 1 FROM public.ds_identity_wakeups WHERE created_at>clock_timestamp()-interval '2 minutes')) THEN
  RAISE EXCEPTION 'identity_mode_change_requires_drain';
 END IF;
 UPDATE public.ds_x1_identity_control SET mode=p_mode WHERE singleton;
 IF p_mode='paused' THEN DELETE FROM public.ds_identity_wakeups; END IF;
END $$;
ALTER TABLE public.ds_identity_jobs ADD COLUMN lease_merchant_id uuid;
ALTER TABLE public.ds_identity_jobs ADD CONSTRAINT ds_x1_merchant_lease_check CHECK ((state='running')=(lease_merchant_id IS NOT NULL));
CREATE UNIQUE INDEX ds_x1_identity_merchant ON public.ds_identity_jobs(lease_merchant_id) WHERE state='running';
CREATE INDEX ds_x1_identity_active ON public.ds_identity_jobs(receipt_id,lease_until) WHERE state='running';
CREATE INDEX ds_x1_identity_due ON public.ds_identity_jobs(available_at,created_at,id) WHERE state IN ('queued','retry');
-- Bounded housekeeping. Lock order: scheduler advisory lock, then job row.
CREATE FUNCTION public.ds_x1_identity_reap() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.ds_identity_jobs SET state=CASE WHEN attempts>=4 THEN 'dead' ELSE 'retry' END,lease_token=NULL,lease_until=NULL,lease_merchant_id=NULL,available_at=clock_timestamp()+interval '30 seconds',last_error='lease_expired',updated_at=clock_timestamp()
 WHERE id IN (SELECT id FROM public.ds_identity_jobs WHERE state='running' AND lease_until<=clock_timestamp() ORDER BY lease_until,id LIMIT 256 FOR UPDATE SKIP LOCKED);
 UPDATE public.ds_identity_jobs q SET state='dead',last_error='analysis_not_current',updated_at=clock_timestamp()
 WHERE q.id IN (SELECT j.id FROM public.ds_identity_jobs j WHERE j.state IN ('queued','retry') AND j.available_at<=statement_timestamp()
 AND NOT EXISTS(SELECT 1 FROM public.receipt_analyses a JOIN public.receipts r ON r.id=a.receipt_id AND r.user_id=a.user_id WHERE a.id=j.analysis_id AND r.id=j.receipt_id AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain' AND r.merchant_id IS NOT NULL)
 ORDER BY j.available_at,j.id LIMIT 256 FOR UPDATE OF j SKIP LOCKED);
END $$;
CREATE FUNCTION public.ds_x1_identity_claim() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.ds_identity_jobs%ROWTYPE; m text; lim integer;
BEGIN
 PERFORM pg_advisory_xact_lock(91202721);
 PERFORM public.ds_x1_identity_reap();
 SELECT mode INTO m FROM public.ds_x1_identity_control WHERE singleton;
 IF m IS NULL OR m='paused' THEN RETURN NULL; END IF;
 lim:=CASE WHEN m='parallel_local' THEN 4 ELSE 1 END;
 -- Count even expired rows not yet reaped: fail closed under contention.
 IF (SELECT count(*) FROM public.ds_identity_jobs WHERE state='running')>=lim THEN RETURN NULL; END IF;
 SELECT q.* INTO j FROM public.ds_identity_jobs q
 JOIN public.receipt_analyses a ON a.id=q.analysis_id AND a.receipt_id=q.receipt_id
 JOIN public.receipts r ON r.id=q.receipt_id AND r.user_id=a.user_id
 WHERE q.state IN ('queued','retry') AND q.available_at<=statement_timestamp() AND q.attempts<4
 AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain' AND r.merchant_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.ds_identity_jobs busy WHERE busy.state='running' AND busy.lease_merchant_id=r.merchant_id)
 ORDER BY q.available_at,q.created_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE public.ds_identity_jobs SET state='running',attempts=attempts+1,lease_token=gen_random_uuid(),lease_merchant_id=(SELECT merchant_id FROM public.receipts WHERE id=j.receipt_id),lease_until=clock_timestamp()+interval '3 minutes',updated_at=clock_timestamp() WHERE id=j.id RETURNING * INTO j;
 RETURN to_jsonb(j)||jsonb_build_object('execution_mode',m);
END $$;
-- Same transaction as each business mutation. Locking the queue row prevents reclamation
-- between the authorization check and the write. Lock source receipt/analysis against invalidation.
CREATE FUNCTION public.ds_x1_identity_assert(p_id uuid,p_token uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j public.ds_identity_jobs%ROWTYPE;
BEGIN
 SELECT * INTO j FROM public.ds_identity_jobs WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR j.state<>'running' OR j.lease_token IS DISTINCT FROM p_token OR j.lease_until<=clock_timestamp() THEN
  RAISE EXCEPTION 'identity_lease_lost' USING ERRCODE='55000';
 END IF;
 PERFORM 1 FROM public.receipt_analyses a JOIN public.receipts r ON r.id=a.receipt_id AND r.user_id=a.user_id
 WHERE a.id=j.analysis_id AND r.id=j.receipt_id AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain' AND r.merchant_id=j.lease_merchant_id FOR SHARE OF a,r;
 IF NOT FOUND THEN RAISE EXCEPTION 'identity_source_invalid' USING ERRCODE='55000'; END IF;
 IF j.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'identity_lease_lost' USING ERRCODE='55000'; END IF;
END $$;
-- Scoped PostgREST client supplies both headers on EVERY request. No headers = legacy paths;
-- this is a fence for the new queue, not a replacement for RLS or legacy authorization.
CREATE FUNCTION public.ds_x1_identity_check_request(p_id uuid,p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE h jsonb;
BEGIN
 h:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
 IF h->>'x-dealscan-job' IS DISTINCT FROM p_id::text OR h->>'x-dealscan-lease' IS DISTINCT FROM p_token::text THEN
  RAISE EXCEPTION 'identity_fence_headers_missing' USING ERRCODE='55000';
 END IF;
 PERFORM public.ds_x1_identity_assert(p_id,p_token);
 RETURN true;
END $$;
CREATE FUNCTION public.ds_x1_identity_fence() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE h jsonb; jid text; tok text;
BEGIN
 h:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
 jid:=h->>'x-dealscan-job'; tok:=h->>'x-dealscan-lease';
 IF jid IS NULL AND tok IS NULL THEN RETURN NULL; END IF;
 IF jid IS NULL OR tok IS NULL THEN RAISE EXCEPTION 'identity_fence_headers_missing' USING ERRCODE='55000'; END IF;
 PERFORM public.ds_x1_identity_assert(jid::uuid,tok::uuid);
 RETURN NULL;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['product_aliases','products','product_source_lookups','receipt_knowledge','receipt_items','price_contexts','price_observations','price_watches','price_signals','price_verifications','eligibility_assessments','refund_claims'] LOOP
  -- No IF EXISTS: missing tables must fail installation, never silently reduce coverage.
  EXECUTE format('CREATE TRIGGER ds_x1_identity_fence BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.ds_x1_identity_fence()',t);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.ds_identity_finish(p_id uuid,p_token uuid,p_ok boolean,p_error text DEFAULT NULL) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 BEGIN PERFORM public.ds_x1_identity_assert(p_id,p_token); EXCEPTION WHEN object_not_in_prerequisite_state THEN RETURN false; END;
 UPDATE public.ds_identity_jobs SET state=CASE WHEN p_ok THEN 'done' WHEN attempts>=4 THEN 'dead' ELSE 'retry' END,
 available_at=clock_timestamp()+make_interval(secs=>30*(2^least(attempts,4))::integer),lease_token=NULL,lease_until=NULL,lease_merchant_id=NULL,
 last_error=CASE WHEN p_ok THEN NULL ELSE left(coalesce(p_error,'worker_error'),120) END,updated_at=clock_timestamp()
 WHERE id=p_id AND state='running' AND lease_token=p_token AND lease_until>clock_timestamp(); RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION public.ds_identity_wake() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE base text; tok uuid; m text; slots integer; ready integer; sent integer:=0;
BEGIN
 PERFORM pg_advisory_xact_lock(91202721);
 DELETE FROM public.ds_identity_wakeups WHERE created_at<=clock_timestamp()-interval '2 minutes';
 PERFORM public.ds_x1_identity_reap();
 SELECT mode INTO m FROM public.ds_x1_identity_control WHERE singleton;
 IF m IS NULL OR m='paused' THEN RETURN 0; END IF;
 slots:=(CASE WHEN m='parallel_local' THEN 4 ELSE 1 END)-(SELECT count(*) FROM public.ds_identity_jobs WHERE state='running')-(SELECT count(*) FROM public.ds_identity_wakeups);
 IF slots<=0 THEN RETURN 0; END IF;
 SELECT count(*) INTO ready FROM (SELECT DISTINCT r.merchant_id FROM public.ds_identity_jobs q JOIN public.receipts r ON r.id=q.receipt_id JOIN public.receipt_analyses a ON a.id=q.analysis_id AND a.receipt_id=r.id AND a.user_id=r.user_id
 WHERE q.state IN ('queued','retry') AND q.available_at<=statement_timestamp() AND q.attempts<4 AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain' AND r.merchant_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.ds_identity_jobs b WHERE b.state='running' AND b.lease_merchant_id=r.merchant_id) LIMIT slots) due;
 IF ready=0 THEN RETURN 0; END IF;
 SELECT details->>'origin' INTO base FROM public.engine_controls WHERE engine_key='launch_collection';
 IF base IS NULL OR base !~ '^https://[a-z0-9-]+\.lovable\.app$' THEN RETURN 0; END IF;
 FOR i IN 1..least(slots,ready) LOOP
  INSERT INTO public.ds_identity_wakeups DEFAULT VALUES RETURNING token INTO tok;
  PERFORM net.http_post(url:=base||'/api/public/jobs/process-receipts',body:=jsonb_build_object('identityToken',tok),headers:='{"Content-Type":"application/json"}'::jsonb,timeout_milliseconds:=120000);
  sent:=sent+1;
 END LOOP;
 RETURN sent;
END $$;
REVOKE ALL ON FUNCTION public.ds_x1_identity_set_mode(text),public.ds_x1_identity_reap(),public.ds_x1_identity_claim(),public.ds_x1_identity_assert(uuid,uuid),public.ds_x1_identity_check_request(uuid,uuid),public.ds_x1_identity_fence() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_x1_identity_claim(),public.ds_x1_identity_check_request(uuid,uuid) TO service_role;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sandbox_exec') THEN
 REVOKE ALL ON public.ds_x1_identity_control FROM sandbox_exec;
 REVOKE ALL ON FUNCTION public.ds_x1_identity_set_mode(text),public.ds_x1_identity_reap(),public.ds_x1_identity_claim(),public.ds_x1_identity_assert(uuid,uuid),public.ds_x1_identity_check_request(uuid,uuid),public.ds_x1_identity_fence() FROM sandbox_exec;
END IF; END $$;
COMMIT;

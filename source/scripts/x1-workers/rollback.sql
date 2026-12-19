-- Offline rollback: stop all routes/cron first; restore 0022 application before enabling traffic.
BEGIN;
SELECT pg_advisory_xact_lock(91202721);
SELECT pg_advisory_xact_lock(91202722);
DO $$ BEGIN IF EXISTS(SELECT 1 FROM ds_identity_jobs WHERE state='running') THEN RAISE EXCEPTION 'rollback_requires_drained_workers'; END IF; END $$;
DELETE FROM ds_identity_wakeups;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['product_aliases','products','product_source_lookups','receipt_knowledge','receipt_items','price_contexts','price_observations','price_watches','price_signals','price_verifications','eligibility_assessments','refund_claims'] LOOP
  EXECUTE format('DROP TRIGGER ds_x1_identity_fence ON public.%I',t);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION public.ds_identity_claim() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
CREATE OR REPLACE FUNCTION public.ds_identity_finish(p_id uuid,p_token uuid,p_ok boolean,p_error text DEFAULT NULL) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.ds_identity_jobs SET state=CASE WHEN p_ok THEN 'done' WHEN attempts>=4 THEN 'dead' ELSE 'retry' END,
 available_at=now()+make_interval(secs=>30*(2^least(attempts,4))::integer),lease_token=NULL,lease_until=NULL,
 last_error=CASE WHEN p_ok THEN NULL ELSE left(coalesce(p_error,'worker_error'),120) END,updated_at=now()
 WHERE id=p_id AND state='running' AND lease_token=p_token AND lease_until>now(); RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION public.ds_identity_wake() RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
DROP FUNCTION public.ds_x1_identity_fence(),public.ds_x1_identity_check_request(uuid,uuid),public.ds_x1_identity_assert(uuid,uuid),public.ds_x1_identity_claim(),public.ds_x1_identity_reap(),public.ds_x1_identity_set_mode(text);
DROP INDEX public.ds_x1_identity_active,public.ds_x1_identity_due,public.ds_x1_identity_merchant;
ALTER TABLE public.ds_identity_jobs DROP CONSTRAINT ds_x1_merchant_lease_check, DROP COLUMN lease_merchant_id;
DROP TABLE public.ds_x1_identity_control;
COMMIT;

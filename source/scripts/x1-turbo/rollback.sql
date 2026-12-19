BEGIN;
SELECT pg_advisory_xact_lock(91202721);
DO $$ BEGIN IF (SELECT mode FROM public.ds_x1_identity_control WHERE singleton) IS DISTINCT FROM 'paused' OR EXISTS (SELECT 1 FROM public.ds_identity_jobs WHERE state='running') THEN RAISE EXCEPTION 'x24_requires_paused_drained_workers'; END IF; END $$;
CREATE OR REPLACE FUNCTION public.ds_x1_identity_reap() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.ds_identity_jobs SET state=CASE WHEN attempts>=4 THEN 'dead' ELSE 'retry' END,lease_token=NULL,lease_until=NULL,lease_merchant_id=NULL,available_at=clock_timestamp()+interval '30 seconds',last_error='lease_expired',updated_at=clock_timestamp()
 WHERE id IN (SELECT id FROM public.ds_identity_jobs WHERE state='running' AND lease_until<=clock_timestamp() ORDER BY lease_until,id LIMIT 256 FOR UPDATE SKIP LOCKED);
 UPDATE public.ds_identity_jobs q SET state='dead',last_error='analysis_not_current',updated_at=clock_timestamp()
 WHERE q.id IN (SELECT j.id FROM public.ds_identity_jobs j WHERE j.state IN ('queued','retry') AND j.available_at<=statement_timestamp()
 AND NOT EXISTS(SELECT 1 FROM public.receipt_analyses a JOIN public.receipts r ON r.id=a.receipt_id AND r.user_id=a.user_id WHERE a.id=j.analysis_id AND r.id=j.receipt_id AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain' AND r.merchant_id IS NOT NULL)
 ORDER BY j.available_at,j.id LIMIT 256 FOR UPDATE OF j SKIP LOCKED);
END $$;
CREATE OR REPLACE FUNCTION public.ds_x1_identity_claim() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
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
DROP INDEX public.ds_x24_reap_due;
DROP INDEX public.ds_x24_reap_expired;
DROP INDEX public.ds_x24_claim_due;
DROP INDEX public.ds_x24_items_page;
DROP INDEX public.ds_x24_watches_context_page;
COMMIT;

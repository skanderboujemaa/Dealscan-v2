-- 0024.1 supersedes the unreleased 0024 candidate. Install offline, workers paused.
BEGIN;
SELECT pg_advisory_xact_lock(91202721);
DO $$ BEGIN IF (SELECT mode FROM public.ds_x1_identity_control WHERE singleton) IS DISTINCT FROM 'paused' OR EXISTS (SELECT 1 FROM public.ds_identity_jobs WHERE state='running') THEN RAISE EXCEPTION 'x24_requires_paused_drained_workers'; END IF; END $$;
CREATE INDEX ds_x24_reap_due ON public.ds_identity_jobs(available_at,id) WHERE state IN ('queued','retry');
CREATE INDEX ds_x24_reap_expired ON public.ds_identity_jobs(lease_until,id) WHERE state='running';
CREATE INDEX ds_x24_claim_due ON public.ds_identity_jobs(available_at,created_at,id) WHERE state IN ('queued','retry') AND attempts<4;
CREATE INDEX ds_x24_items_page ON public.receipt_items(analysis_id,receipt_id,id) WHERE line_kind='product';
CREATE INDEX ds_x24_watches_context_page ON public.price_watches(price_context_id,id);
CREATE OR REPLACE FUNCTION public.ds_x1_identity_reap() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.ds_identity_jobs SET state=CASE WHEN attempts>=4 THEN 'dead' ELSE 'retry' END,lease_token=NULL,lease_until=NULL,lease_merchant_id=NULL,available_at=clock_timestamp()+interval '30 seconds',last_error='lease_expired',updated_at=clock_timestamp()
 WHERE id IN (SELECT id FROM public.ds_identity_jobs WHERE state='running' AND lease_until<=clock_timestamp() ORDER BY lease_until,id LIMIT 256 FOR UPDATE SKIP LOCKED);
 UPDATE public.ds_identity_jobs q SET state='dead',last_error='analysis_not_current',updated_at=clock_timestamp()
 WHERE q.id IN (SELECT j.id FROM (SELECT id FROM public.ds_identity_jobs WHERE state IN ('queued','retry') AND available_at<=statement_timestamp() ORDER BY available_at,id LIMIT 256) head JOIN public.ds_identity_jobs j ON j.id=head.id WHERE j.state IN ('queued','retry') AND j.available_at<=statement_timestamp()
 AND NOT EXISTS(SELECT 1 FROM public.receipt_analyses a JOIN public.receipts r ON r.id=a.receipt_id AND r.user_id=a.user_id WHERE a.id=j.analysis_id AND r.id=j.receipt_id AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain' AND r.merchant_id IS NOT NULL)
 ORDER BY j.available_at,j.id LIMIT 256 FOR UPDATE OF j SKIP LOCKED);
END $$;
-- Read the partial due index in bounded keyset pages; do not join a million-row
-- queue to sources before selecting a head. Lock only a viable candidate and
-- revalidate its source in the same transaction, preserving scheduler lock order.
CREATE OR REPLACE FUNCTION public.ds_x1_identity_claim() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET plan_cache_mode=force_custom_plan AS $$
DECLARE
 j public.ds_identity_jobs%ROWTYPE; c record; m text; lim integer; merchant uuid;
 after_due timestamptz; after_created timestamptz; after_id uuid;
 page_count integer; cutoff timestamptz:=statement_timestamp();
BEGIN
 PERFORM pg_advisory_xact_lock(91202721);
 PERFORM public.ds_x1_identity_reap();
 SELECT mode INTO m FROM public.ds_x1_identity_control WHERE singleton;
 IF m IS NULL OR m='paused' THEN RETURN NULL; END IF;
 lim:=CASE WHEN m='parallel_local' THEN 4 ELSE 1 END;
 IF (SELECT count(*) FROM public.ds_identity_jobs WHERE state='running')>=lim THEN RETURN NULL; END IF;
 LOOP
  page_count:=0;
  FOR c IN SELECT q.id,q.analysis_id,q.receipt_id,q.available_at,q.created_at
   FROM public.ds_identity_jobs q
   WHERE q.state IN ('queued','retry') AND q.attempts<4 AND q.available_at<=cutoff
   AND (after_id IS NULL OR (q.available_at,q.created_at,q.id)>(after_due,after_created,after_id))
   ORDER BY q.available_at,q.created_at,q.id LIMIT 128
  LOOP
   page_count:=page_count+1;
   after_due:=c.available_at; after_created:=c.created_at; after_id:=c.id;
   -- Primary-key lookups only; don't lock blocked or obsolete sources.
   SELECT r.merchant_id INTO merchant FROM public.receipt_analyses a
   JOIN public.receipts r ON r.id=c.receipt_id AND r.user_id=a.user_id
   WHERE a.id=c.analysis_id AND a.receipt_id=r.id AND a.is_current AND a.status='completed'
   AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain'
   AND r.merchant_id IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM public.ds_identity_jobs b WHERE b.state='running' AND b.lease_merchant_id=r.merchant_id);
   IF NOT FOUND THEN CONTINUE; END IF;
   SELECT q.* INTO j FROM public.ds_identity_jobs q WHERE q.id=c.id
    AND q.state IN ('queued','retry') AND q.attempts<4 AND q.available_at<=cutoff
    AND q.analysis_id=c.analysis_id AND q.receipt_id=c.receipt_id
    AND q.available_at=c.available_at AND q.created_at=c.created_at FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN CONTINUE; END IF;
   -- Lock and recheck source after acquiring the job lock (same order as assert).
   SELECT r.merchant_id INTO merchant FROM public.receipt_analyses a
   JOIN public.receipts r ON r.id=j.receipt_id AND r.user_id=a.user_id
   WHERE a.id=j.analysis_id AND a.receipt_id=r.id AND a.is_current AND a.status='completed'
   AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain'
   AND r.merchant_id IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM public.ds_identity_jobs b WHERE b.state='running' AND b.lease_merchant_id=r.merchant_id)
   FOR SHARE OF a,r;
   IF NOT FOUND THEN CONTINUE; END IF;
   UPDATE public.ds_identity_jobs SET state='running',attempts=attempts+1,
    lease_token=gen_random_uuid(),lease_merchant_id=merchant,
    lease_until=clock_timestamp()+interval '3 minutes',updated_at=clock_timestamp()
    WHERE id=j.id RETURNING * INTO j;
   RETURN to_jsonb(j)||jsonb_build_object('execution_mode',m);
  END LOOP;
  IF page_count<128 THEN RETURN NULL; END IF;
 END LOOP;
END $$;
COMMIT;

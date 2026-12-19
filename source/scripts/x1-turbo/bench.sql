\set ON_ERROR_STOP on
\timing on
SELECT count(*) AS total_rows,count(*) FILTER(WHERE state='queued') AS queued_rows FROM public.ds_identity_jobs;
-- Compare identical queue state before and after migration. Five maintenance calls only.
DO $$ DECLARE t timestamptz:=clock_timestamp(); i integer; BEGIN
 FOR i IN 1..5 LOOP PERFORM public.ds_x1_identity_reap(); END LOOP;
 RAISE NOTICE 'REAP_ONLY_5_CALLS_MS=%',round((extract(epoch FROM clock_timestamp()-t)*1000)::numeric,3);
END $$;
EXPLAIN (ANALYZE,BUFFERS) SELECT id FROM public.ds_identity_jobs WHERE state IN ('queued','retry') AND available_at<=statement_timestamp() ORDER BY available_at,id LIMIT 256;

EXPLAIN (COSTS, SETTINGS) SELECT q.* FROM public.ds_identity_jobs q
 JOIN public.receipt_analyses a ON a.id=q.analysis_id AND a.receipt_id=q.receipt_id
 JOIN public.receipts r ON r.id=q.receipt_id AND r.user_id=a.user_id
 WHERE q.state IN ('queued','retry') AND q.available_at<=statement_timestamp() AND q.attempts<4
 AND a.is_current AND a.status='completed' AND r.status='completed' AND r.duplicate_of_id IS NULL AND r.duplicate_status IS DISTINCT FROM 'certain' AND r.merchant_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.ds_identity_jobs busy WHERE busy.state='running' AND busy.lease_merchant_id=r.merchant_id)
 ORDER BY q.available_at,q.created_at,q.id LIMIT 1 FOR UPDATE OF q SKIP LOCKED;
EXPLAIN (ANALYZE,BUFFERS) SELECT id,analysis_id,receipt_id,available_at,created_at FROM public.ds_identity_jobs
 WHERE state IN ('queued','retry') AND attempts<4 AND available_at<=statement_timestamp()
 ORDER BY available_at,created_at,id LIMIT 128;

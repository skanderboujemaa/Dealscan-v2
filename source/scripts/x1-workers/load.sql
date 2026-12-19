\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
-- SQL queue-only stress fixture; no identification HTTP traffic, OCR or realistic request latency.
DO $$ DECLARE k int; r uuid; a uuid; u uuid; j jsonb; n int:=0; started timestamptz; BEGIN
 FOR k IN 1..10 LOOP
  r:=gen_random_uuid(); a:=gen_random_uuid(); u:=gen_random_uuid();
  INSERT INTO receipts(id,user_id,status,merchant_id,total_amount) VALUES(r,u,'completed',gen_random_uuid(),100);
  INSERT INTO receipt_analyses VALUES(a,r,u,true,'running');
  INSERT INTO receipt_items(analysis_id,receipt_id,user_id,merchant_reference,line_kind) SELECT a,r,u,'x23-load-'||k||'-'||i,'product' FROM generate_series(1,100) i;
  UPDATE receipt_analyses SET status='completed' WHERE id=a;
  UPDATE ds_identity_jobs SET available_at=now()-interval '1 minute' WHERE analysis_id=a;
 END LOOP;
 PERFORM pg_temp.ok((SELECT count(*)=1000 FROM ds_identity_jobs WHERE reference LIKE 'x23-load-%'),'1000 tasks persisted');
 PERFORM ds_x1_identity_set_mode('parallel_local');
 started:=clock_timestamp();
 LOOP
  j:=ds_x1_identity_claim(); EXIT WHEN j IS NULL;
  IF NOT ds_identity_finish((j->>'id')::uuid,(j->>'lease_token')::uuid,true) THEN RAISE EXCEPTION 'load finish failed'; END IF;
  n:=n+1;
 END LOOP;
 RAISE NOTICE 'QUEUE_SQL_ONLY: % jobs, % ms, single transaction',n,extract(epoch FROM clock_timestamp()-started)*1000;
 PERFORM pg_temp.ok(n=1000,'1000 jobs reserved and finished');
 PERFORM pg_temp.ok((SELECT count(*)=1000 FROM ds_identity_jobs WHERE reference LIKE 'x23-load-%' AND state='done'),'no lost synthetic tasks');
 PERFORM ds_x1_identity_set_mode('paused');
END $$;

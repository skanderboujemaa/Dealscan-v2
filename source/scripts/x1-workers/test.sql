\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
-- A deterministic queue, with multiple references per merchant and separate merchants.
DO $$ DECLARE k int; r uuid; a uuid; u uuid; m uuid; BEGIN
 FOR k IN 1..6 LOOP
  r:=gen_random_uuid(); a:=gen_random_uuid(); u:=gen_random_uuid(); m:=gen_random_uuid();
  INSERT INTO receipts(id,user_id,status,merchant_id,total_amount) VALUES(r,u,'completed',m,100);
  INSERT INTO receipt_analyses VALUES(a,r,u,true,'running');
  INSERT INTO receipt_items(analysis_id,receipt_id,user_id,merchant_reference,line_kind) VALUES(a,r,u,'x23-'||k||'-a','product'),(a,r,u,'x23-'||k||'-b','product');
  UPDATE receipt_analyses SET status='completed' WHERE id=a;
  UPDATE ds_identity_jobs SET available_at=now()-interval '10 minutes'+k*interval '1 second' WHERE analysis_id=a;
 END LOOP;
END $$;
DO $$ DECLARE j jsonb; k jsonb; jid uuid; tok uuid; a uuid; wake uuid; wrong uuid:=gen_random_uuid(); before_count bigint; t text; BEGIN
 PERFORM pg_temp.ok(ds_x1_identity_claim() IS NULL,'installed paused');
 PERFORM pg_temp.ok(ds_identity_wake()=0,'paused cannot dispatch');
 PERFORM pg_temp.ok(ds_identity_claim() IS NULL,'old worker protocol disabled');
 PERFORM pg_temp.ok(NOT has_function_privilege('anon','ds_x1_identity_claim()','EXECUTE'),'anon cannot claim');
 PERFORM pg_temp.ok(NOT has_function_privilege('authenticated','ds_x1_identity_check_request(uuid,uuid)','EXECUTE'),'authenticated cannot authorize request');
 PERFORM pg_temp.ok(NOT has_function_privilege('sandbox_exec','ds_x1_identity_claim()','EXECUTE'),'sandbox cannot claim');
 PERFORM pg_temp.ok(NOT has_function_privilege('service_role','ds_x1_identity_set_mode(text)','EXECUTE'),'service role cannot activate');
 PERFORM pg_temp.ok(NOT has_table_privilege('service_role','ds_x1_identity_control','UPDATE'),'service role cannot change mode');
 PERFORM public.ds_x1_identity_set_mode('serial');
 j:=ds_x1_identity_claim(); jid:=(j->>'id')::uuid; tok:=(j->>'lease_token')::uuid; a:=(j->>'analysis_id')::uuid;
 PERFORM pg_temp.ok(j->>'execution_mode'='serial','serial lease');
 PERFORM pg_temp.ok(ds_x1_identity_claim() IS NULL,'serial capacity one');
 BEGIN PERFORM ds_x1_identity_set_mode('parallel_local'); RAISE EXCEPTION 'mode switched while active'; EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'identity_mode_change_requires_drain' THEN RAISE; END IF; END;
 PERFORM pg_temp.ok(true,'mode switch denied while running');
 PERFORM set_config('request.headers','{}',true);
 BEGIN PERFORM ds_x1_identity_check_request(jid,tok); RAISE EXCEPTION 'missing headers accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 PERFORM pg_temp.ok(true,'missing headers rejected at preflight');
 PERFORM set_config('request.headers',jsonb_build_object('x-dealscan-job',jid)::text,true);
 BEGIN INSERT INTO product_aliases(value) VALUES('bad'); RAISE EXCEPTION 'partial header accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 PERFORM pg_temp.ok(true,'partial header rejected at mutation');
 PERFORM set_config('request.headers',jsonb_build_object('x-dealscan-job',jid,'x-dealscan-lease',wrong)::text,true);
 BEGIN INSERT INTO product_aliases(value) VALUES('bad'); RAISE EXCEPTION 'wrong token accepted'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 PERFORM pg_temp.ok(true,'wrong token rejected at mutation');
 PERFORM set_config('request.headers',jsonb_build_object('x-dealscan-job',jid,'x-dealscan-lease',tok)::text,true);
 PERFORM pg_temp.ok(ds_x1_identity_check_request(jid,tok),'headers and valid lease reach SQL');
 INSERT INTO product_aliases(value) VALUES('good');
 PERFORM pg_temp.ok((SELECT count(*)=1 FROM product_aliases WHERE value='good'),'authorized mutation committed within transaction');
 -- Expire at the source; every guarded table rejects the stale request even if its UPDATE touches zero rows.
 UPDATE ds_identity_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=jid;
 FOREACH t IN ARRAY ARRAY['product_aliases','products','product_source_lookups','receipt_knowledge','receipt_items','price_contexts','price_observations','price_watches','price_signals','price_verifications','eligibility_assessments','refund_claims'] LOOP
  BEGIN EXECUTE format('DELETE FROM public.%I WHERE false',t); RAISE EXCEPTION 'stale mutation accepted: %',t; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
  PERFORM pg_temp.ok(true,'expired lease blocked on '||t);
 END LOOP;
 PERFORM pg_temp.ok(NOT ds_identity_finish(jid,tok,true),'expired finish rejected');
 PERFORM set_config('request.headers','{}',true);
 PERFORM ds_x1_identity_reap();
 PERFORM pg_temp.ok((SELECT state='retry' AND lease_merchant_id IS NULL FROM ds_identity_jobs WHERE id=jid),'expired lease recovered');
 UPDATE ds_identity_jobs SET available_at=now()-interval '1 day' WHERE id=jid;
 k:=ds_x1_identity_claim();
 PERFORM pg_temp.ok(k->>'id'=jid::text AND k->>'lease_token'<>tok::text,'same task reclaimed with fresh token');
 PERFORM set_config('request.headers',jsonb_build_object('x-dealscan-job',jid,'x-dealscan-lease',tok)::text,true);
 BEGIN UPDATE product_aliases SET value='stale' WHERE value='good'; RAISE EXCEPTION 'old token wrote after reclaim'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 PERFORM pg_temp.ok((SELECT count(*)=0 FROM product_aliases WHERE value='stale'),'old token cannot mutate after reclaim');
 PERFORM set_config('request.headers',jsonb_build_object('x-dealscan-job',jid,'x-dealscan-lease',k->>'lease_token')::text,true);
 UPDATE product_aliases SET value='new' WHERE value='good';
 PERFORM pg_temp.ok((SELECT count(*)=1 FROM product_aliases WHERE value='new'),'replacement token can mutate');
 -- Source invalidation also fences writes, even with a valid time and token.
 UPDATE receipt_analyses SET is_current=false WHERE id=a;
 BEGIN UPDATE product_aliases SET value='invalid' WHERE value='new'; RAISE EXCEPTION 'obsolete analysis wrote'; EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 PERFORM pg_temp.ok(NOT ds_identity_finish(jid,(k->>'lease_token')::uuid,true),'obsolete analysis cannot finish');
 PERFORM set_config('request.headers','{}',true);
 UPDATE receipt_analyses SET is_current=true WHERE id=a;
 PERFORM pg_temp.ok(ds_identity_finish(jid,(k->>'lease_token')::uuid,true),'valid replacement completes');
 PERFORM ds_x1_identity_set_mode('parallel_local');
 -- Previous 0021 synthetic wake calls may exist. Count only the new dispatches.
 SELECT count(*) INTO before_count FROM net.calls;
 PERFORM pg_temp.ok(ds_identity_wake()=4,'four local wakeups');
 PERFORM pg_temp.ok(ds_identity_wake()=0,'pending wakeup cap');
 PERFORM pg_temp.ok((SELECT count(*)=before_count+4 FROM net.calls),'four simulated HTTP calls');
 FOR wake IN SELECT token FROM ds_identity_wakeups LOOP
  PERFORM pg_temp.ok(ds_identity_consume_wake(wake),'wake token accepted once');
  PERFORM pg_temp.ok(NOT ds_identity_consume_wake(wake),'wake token replay refused');
 END LOOP;
END $$;

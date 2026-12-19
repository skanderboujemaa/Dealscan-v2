\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
DO $$ DECLARE n int; r uuid; a uuid; u uuid:=gen_random_uuid(); m uuid:=gen_random_uuid(); j jsonb; t uuid; BEGIN
 FOREACH n IN ARRAY ARRAY[15,50,100] LOOP
 r:=gen_random_uuid(); a:=gen_random_uuid(); INSERT INTO receipts VALUES(r,u,'completed',NULL,m); INSERT INTO receipt_analyses VALUES(a,r,u,true,'running');
 INSERT INTO receipt_items(analysis_id,receipt_id,user_id,merchant_reference,line_kind) SELECT a,r,u,CASE WHEN x<=3 THEN 'repeat' ELSE x::text END,'product' FROM generate_series(1,n) x;
 UPDATE receipt_analyses SET status='completed' WHERE id=a;
 PERFORM pg_temp.ok((SELECT count(*) FROM ds_identity_jobs WHERE analysis_id=a)=n-2,'volume et répétitions '||n);
 PERFORM pg_temp.ok(ds_identity_enqueue(a)=0,'rejeu sans doublon '||n);
 END LOOP;
 PERFORM pg_temp.ok((SELECT count(*) FROM ds_identity_jobs)=159,'trois tickets indépendants');
 j:=ds_identity_claim(); PERFORM pg_temp.ok(j IS NOT NULL,'réservation');
 PERFORM pg_temp.ok(ds_identity_claim() IS NULL,'exclusion second worker');
 PERFORM pg_temp.ok(NOT ds_identity_finish((j->>'id')::uuid,gen_random_uuid(),true),'jeton incorrect');
 UPDATE ds_identity_jobs SET lease_until=now()-interval '1 second' WHERE id=(j->>'id')::uuid;
 PERFORM ds_identity_claim();
 PERFORM pg_temp.ok((SELECT state='retry' AND last_error='lease_expired' FROM ds_identity_jobs WHERE id=(j->>'id')::uuid),'reprise après interruption');
 PERFORM pg_temp.ok(NOT ds_identity_finish((j->>'id')::uuid,(j->>'lease_token')::uuid,true),'ancien jeton refusé');
 UPDATE ds_identity_jobs SET state='done',lease_token=NULL,lease_until=NULL WHERE state='running';
 UPDATE ds_identity_jobs SET available_at=now()-interval '1 second' WHERE id=(j->>'id')::uuid;
 j:=ds_identity_claim(); PERFORM pg_temp.ok(j IS NOT NULL,'nouvelle réservation');
 PERFORM pg_temp.ok(ds_identity_finish((j->>'id')::uuid,(j->>'lease_token')::uuid,true),'fin enregistrée');
 INSERT INTO engine_controls VALUES('launch_collection','{"origin":"https://example.lovable.app"}');
 PERFORM pg_temp.ok(ds_identity_wake()=1,'réveil HTTP simulé');
 PERFORM pg_temp.ok(ds_identity_wake()=0,'pas de double réveil');
 SELECT token INTO t FROM ds_identity_wakeups; PERFORM pg_temp.ok(ds_identity_consume_wake(t),'jeton valide');
 PERFORM pg_temp.ok(NOT ds_identity_consume_wake(t),'jeton à usage unique');
 PERFORM pg_temp.ok(NOT has_function_privilege('anon','ds_identity_claim()','EXECUTE'),'anon fermé');
 PERFORM pg_temp.ok(NOT has_function_privilege('authenticated','ds_identity_claim()','EXECUTE'),'authenticated fermé');
 PERFORM pg_temp.ok(NOT has_table_privilege('sandbox_exec','ds_identity_jobs','SELECT'),'sandbox fermé');
END $$;

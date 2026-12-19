\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
SELECT pg_temp.ok(ds_x1_identity_claim() IS NULL,'paused refuses claim');
SELECT pg_temp.ok(has_function_privilege('service_role','ds_x1_identity_claim()','EXECUTE') AND NOT has_function_privilege('anon','ds_x1_identity_claim()','EXECUTE') AND NOT has_function_privilege('authenticated','ds_x1_identity_claim()','EXECUTE') AND NOT has_function_privilege('sandbox_exec','ds_x1_identity_claim()','EXECUTE'),'claim permissions unchanged');
DO $$ DECLARE j jsonb; k jsonb; other_r uuid:=gen_random_uuid(); other_a uuid:=gen_random_uuid(); other_u uuid:=gen_random_uuid(); BEGIN
 INSERT INTO receipts(id,user_id,status,merchant_id,total_amount) VALUES(other_r,other_u,'completed',gen_random_uuid(),100);
 INSERT INTO receipt_analyses VALUES(other_a,other_r,other_u,true,'completed');
 INSERT INTO ds_identity_jobs(analysis_id,receipt_id,reference,available_at) VALUES
 ('24000000-0000-0000-0000-000000000004','24000000-0000-0000-0000-000000000001','x241-first',now()-interval '4 hours'),
 (other_a,other_r,'x241-other',now()-interval '2 hours');
 INSERT INTO ds_identity_jobs(analysis_id,receipt_id,reference,available_at)
 SELECT '24000000-0000-0000-0000-000000000004','24000000-0000-0000-0000-000000000001','x241-blocked-'||i,now()-interval '3 hours'+i*interval '1 second' FROM generate_series(1,260) i;
 PERFORM ds_x1_identity_set_mode('parallel_local');
 j:=ds_x1_identity_claim();
 PERFORM pg_temp.ok(j->>'reference'='x241-first','oldest eligible task first');
 k:=ds_x1_identity_claim();
 PERFORM pg_temp.ok(k->>'reference'='x241-other','other merchant reached after 260 blocked rows (three pages)');
 PERFORM pg_temp.ok((SELECT count(*)=2 AND count(DISTINCT lease_merchant_id)=2 FROM ds_identity_jobs WHERE state='running'),'two distinct merchants only');
 PERFORM pg_temp.ok(ds_x1_identity_claim() IS NULL,'no duplicate assignment for busy merchants');
 PERFORM pg_temp.ok(NOT ds_identity_finish((j->>'id')::uuid,gen_random_uuid(),true),'wrong token rejected');
 PERFORM pg_temp.ok(ds_identity_finish((j->>'id')::uuid,(j->>'lease_token')::uuid,true),'first task completed');
 j:=ds_x1_identity_claim();
 PERFORM pg_temp.ok(j->>'reference'='x241-blocked-1','oldest blocked task resumes when merchant free');
 UPDATE ds_identity_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=(j->>'id')::uuid;
 PERFORM pg_temp.ok(NOT ds_identity_finish((j->>'id')::uuid,(j->>'lease_token')::uuid,true),'expired token rejected');
 PERFORM ds_x1_identity_reap();
 PERFORM pg_temp.ok((SELECT state='retry' AND lease_token IS NULL FROM ds_identity_jobs WHERE id=(j->>'id')::uuid),'expired task recovered');
END $$;
ROLLBACK;

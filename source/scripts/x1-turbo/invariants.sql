\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
SELECT pg_temp.ok((SELECT mode='paused' FROM ds_x1_identity_control WHERE singleton),'migration retains paused mode');
SELECT pg_temp.ok(NOT has_function_privilege('anon','ds_x1_identity_reap()','EXECUTE') AND NOT has_function_privilege('authenticated','ds_x1_identity_reap()','EXECUTE') AND NOT has_function_privilege('service_role','ds_x1_identity_reap()','EXECUTE') AND NOT has_function_privilege('sandbox_exec','ds_x1_identity_reap()','EXECUTE'),'maintenance grants unchanged');
INSERT INTO receipt_analyses(id,receipt_id,user_id,is_current,status) VALUES('24000000-0000-0000-0000-000000000005','24000000-0000-0000-0000-000000000001','24000000-0000-0000-0000-000000000002',false,'completed');
INSERT INTO ds_identity_jobs(analysis_id,receipt_id,reference,available_at) VALUES
('24000000-0000-0000-0000-000000000005','24000000-0000-0000-0000-000000000001','x24-invalid-head',now()-interval '2 hours'),
('24000000-0000-0000-0000-000000000005','24000000-0000-0000-0000-000000000001','x24-invalid-tail',now()-interval '30 minutes');
SELECT ds_x1_identity_reap();
SELECT pg_temp.ok((SELECT state='dead' FROM ds_identity_jobs WHERE reference='x24-invalid-head'),'invalid head reaped');
SELECT pg_temp.ok((SELECT state='queued' FROM ds_identity_jobs WHERE reference='x24-invalid-tail'),'bounded head leaves invalid tail for later maintenance');
SELECT ds_x1_identity_set_mode('parallel_local');

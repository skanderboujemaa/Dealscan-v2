\set ON_ERROR_STOP on
INSERT INTO ds_identity_jobs(analysis_id,receipt_id,reference,state,attempts,available_at)
SELECT '24000000-0000-0000-0000-000000000004','24000000-0000-0000-0000-000000000001','x24-history-'||i,'done',1,now()-interval '1 day'
FROM generate_series(:first::integer,:last::integer) i;
ANALYZE public.ds_identity_jobs;

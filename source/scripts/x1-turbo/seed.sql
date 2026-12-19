\set ON_ERROR_STOP on
-- Single synthetic ticket; jobs are inserted directly to isolate the queue, not OCR or HTTP.
INSERT INTO receipts(id,user_id,status,merchant_id,total_amount) VALUES('24000000-0000-0000-0000-000000000001','24000000-0000-0000-0000-000000000002','completed','24000000-0000-0000-0000-000000000003',100);
INSERT INTO receipt_analyses(id,receipt_id,user_id,is_current,status) VALUES('24000000-0000-0000-0000-000000000004','24000000-0000-0000-0000-000000000001','24000000-0000-0000-0000-000000000002',true,'completed');
INSERT INTO ds_identity_jobs(analysis_id,receipt_id,reference,available_at)
SELECT '24000000-0000-0000-0000-000000000004','24000000-0000-0000-0000-000000000001','x24-active-'||i,now()-interval '1 hour' FROM generate_series(1,10000) i;

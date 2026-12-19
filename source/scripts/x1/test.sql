\set ON_ERROR_STOP on
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
DO $$
DECLARE u uuid:=gen_random_uuid(); r uuid:=gen_random_uuid(); w1 uuid:=gen_random_uuid(); w2 uuid:=gen_random_uuid(); w3 uuid:=gen_random_uuid(); i1 uuid:=gen_random_uuid(); i2 uuid:=gen_random_uuid(); i3 uuid:=gen_random_uuid(); f1 uuid:=gen_random_uuid(); f2 uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); result jsonb;
BEGIN
 INSERT INTO receipts(id,user_id,status,merchant_id,total_amount) VALUES(r,u,'completed',gen_random_uuid(),100);
 INSERT INTO price_watches(id,user_id,receipt_id,receipt_item_id) VALUES(w1,u,r,i1),(w2,u,r,i2),(w3,u,r,i3);
 INSERT INTO refund_opportunities(id,watch_id,user_id,receipt_id,receipt_item_id) VALUES(f1,w1,u,r,i1),(f2,w2,u,r,i2);
 INSERT INTO refund_claims(id,watch_id,user_id,claimed_amount) VALUES(c,w3,u,40);
 PERFORM pg_temp.ok(ds_x1_declare_refund(f1,gen_random_uuid(),60,false)->>'status'='not_found','wrong owner denied');
 PERFORM pg_temp.ok(ds_x1_declare_refund(f1,u,0,false)->>'status'='invalid_amount','zero denied');
 PERFORM pg_temp.ok(ds_x1_declare_refund(f1,u,60,false)->>'status'='refunded','first declaration');
 PERFORM pg_temp.ok(ds_x1_declare_refund(f1,u,60,false)->>'status'='already_refunded','replay idempotent');
 result:=ds_x1_declare_refund(f2,u,41,false);
 PERFORM pg_temp.ok(result->>'status'='amount_too_high' AND (result->>'max')::numeric=40,'aggregate ticket cap');
 PERFORM pg_temp.ok(ds_x1_declare_refund(f1,u,50,true)->>'status'='corrected','correction replaces previous amount');
 PERFORM pg_temp.ok(ds_x1_declare_refund(f1,u,50,true)->>'status'='unchanged','correction replay idempotent');
 PERFORM pg_temp.ok((SELECT jsonb_array_length(history)=2 FROM refund_opportunities WHERE id=f1),'history exactly two events');
 PERFORM pg_temp.ok((SELECT count(*)=2 FROM audit_log WHERE entity_id=f1),'audit exactly two events');
 BEGIN UPDATE refund_opportunities SET status='ended' WHERE id=f1; RAISE EXCEPTION 'expected stale close denial'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.ok((SELECT status='refunded' AND received_amount=50 FROM refund_opportunities WHERE id=f1),'stale close refused');
 PERFORM pg_temp.ok(ds_x1_record_payment(c,'p1',20)->>'status'='partially_received','partial payment');
 PERFORM pg_temp.ok((ds_x1_record_payment(c,'p1',20)->>'receivedCents')::int=2000,'payment replay');
 BEGIN PERFORM ds_x1_record_payment(c,'p1',21); RAISE EXCEPTION 'expected reference conflict'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.ok((SELECT count(*)=1 FROM refund_payments WHERE claim_id=c),'one payment per reference');
 result:=ds_x1_declare_refund(f2,u,31,false);
 PERFORM pg_temp.ok(result->>'status'='amount_too_high' AND (result->>'max')::numeric=30,'payment included in ticket cap');
 PERFORM pg_temp.ok(ds_x1_record_payment(c,'p2',20)->>'status'='fully_received','second payment settles claim');
 PERFORM pg_temp.ok(ds_x1_declare_refund(f2,u,10,false)->>'status'='refunded','exact receipt cap');
 PERFORM pg_temp.ok((SELECT sum(received_amount) FROM refund_opportunities WHERE receipt_id=r)=60,'declared total 60');
 PERFORM pg_temp.ok((SELECT sum(amount) FROM refund_payments WHERE claim_id=c)=40,'paid total 40');
 BEGIN UPDATE refund_opportunities SET received_amount=11 WHERE id=f2; RAISE EXCEPTION 'expected direct cap denial'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.ok((SELECT received_amount=10 FROM refund_opportunities WHERE id=f2),'direct write cannot bypass cap');
 BEGIN UPDATE refund_opportunities SET user_id=gen_random_uuid() WHERE id=f2; RAISE EXCEPTION 'expected owner immutability'; EXCEPTION WHEN check_violation THEN NULL; END;
 PERFORM pg_temp.ok((SELECT user_id=u FROM refund_opportunities WHERE id=f2),'owner immutable');
 PERFORM pg_temp.ok(NOT has_function_privilege('anon','ds_x1_declare_refund(uuid,uuid,numeric,boolean)','EXECUTE'),'anon RPC blocked');
 PERFORM pg_temp.ok(NOT has_function_privilege('authenticated','ds_x1_record_payment(uuid,text,numeric)','EXECUTE'),'authenticated payment RPC blocked');
 PERFORM pg_temp.ok(NOT has_function_privilege('sandbox_exec','ds_x1_declare_refund(uuid,uuid,numeric,boolean)','EXECUTE'),'sandbox RPC blocked');
 PERFORM pg_temp.ok(has_function_privilege('service_role','ds_x1_declare_refund(uuid,uuid,numeric,boolean)','EXECUTE'),'service RPC available');
END $$;
-- Prove financial and audit writes fail together.
CREATE FUNCTION pg_temp.fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit failure' USING ERRCODE='P0001'; END $$;
CREATE TRIGGER lab_fail_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_audit();
DO $$ DECLARE f record; before_count int; BEGIN
 SELECT id,user_id,received_amount,history INTO f FROM refund_opportunities WHERE status='refunded' AND received_amount=50 LIMIT 1;
 SELECT count(*) INTO before_count FROM audit_log WHERE entity_id=f.id;
 BEGIN PERFORM ds_x1_declare_refund(f.id,f.user_id,49,true); RAISE EXCEPTION 'unexpected successful correction' USING ERRCODE='XX000'; EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL; END;
 PERFORM pg_temp.ok((SELECT received_amount=f.received_amount AND history=f.history FROM refund_opportunities WHERE id=f.id),'audit failure rolls back financial amount and history');
 PERFORM pg_temp.ok((SELECT count(*)=before_count FROM audit_log WHERE entity_id=f.id),'audit failure leaves no orphan entry');
END $$;
DROP TRIGGER lab_fail_audit ON audit_log;
-- Two concurrent declarations, 70+70 on a ticket of 100. Exactly one must win.
INSERT INTO receipts(id,user_id,status,merchant_id,total_amount) VALUES('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','completed',gen_random_uuid(),100);
INSERT INTO price_watches(id,user_id,receipt_id,receipt_item_id) VALUES
('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000001'),
('30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','40000000-0000-0000-0000-000000000002');
INSERT INTO refund_opportunities(id,watch_id,user_id,receipt_id,receipt_item_id) SELECT ('50000000-0000-0000-0000-00000000000'||right(id::text,1))::uuid,id,user_id,receipt_id,receipt_item_id FROM price_watches WHERE receipt_id='10000000-0000-0000-0000-000000000001';

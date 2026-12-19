-- Isolated integration test: the inner exception rolls back every fixture and planner write.
DO $$
DECLARE r public.receipts%ROWTYPE; i public.receipt_items%ROWTYPE; base public.price_contexts%ROWTYPE;
 c1 uuid:=gen_random_uuid(); c2 uuid:=gen_random_uuid(); observation uuid:=gen_random_uuid(); blocked uuid:=gen_random_uuid();
 n integer; result jsonb; key_prefix text:='radar-test:'||gen_random_uuid();
BEGIN
 BEGIN
 SELECT * INTO STRICT r FROM receipts WHERE merchant_id=(SELECT id FROM merchants WHERE name='Walmart' LIMIT 1) LIMIT 1;
 SELECT * INTO STRICT i FROM receipt_items WHERE receipt_id=r.id AND price_context_id IS NOT NULL AND product_id IS NOT NULL LIMIT 1;
 SELECT * INTO STRICT base FROM price_contexts WHERE id=i.price_context_id;
 INSERT INTO price_contexts(id,context_key,merchant_id,product_id,variant_key,country,currency,seller,zone_key,channel,is_complete)
 SELECT c1,key_prefix||':1',r.merchant_id,base.product_id,'test1','CA','CAD','Walmart','store:TEST1','store',true UNION ALL
 SELECT c2,key_prefix||':2',r.merchant_id,base.product_id,'test2','CA','CAD','Walmart','store:TEST2','store',true;
 INSERT INTO price_watches(watch_key,price_context_id,receipt_item_id,receipt_id,user_id,identity_confirmed,purchase_date,paid_unit_price,watch_until)
 SELECT key_prefix||':'||g,c1,i.id,r.id,gen_random_uuid(),true,CURRENT_DATE-1,10,CURRENT_DATE FROM generate_series(1,1000) g;
 ASSERT (SELECT count(*)=1000 AND min(watch_until)=CURRENT_DATE+29 FROM price_watches WHERE price_context_id=c1),'policy deadline';
 INSERT INTO price_watches(watch_key,price_context_id,receipt_item_id,receipt_id,user_id,identity_confirmed,purchase_date,paid_unit_price,watch_until)
 VALUES(key_prefix||':other',c2,i.id,r.id,gen_random_uuid(),true,CURRENT_DATE-1,10,CURRENT_DATE);
 INSERT INTO price_observations(id,observation_key,price_context_id,merchant_id,kind,source,identity_confirmed,observed_on,unit_price,currency)
 VALUES(observation,key_prefix,c1,r.merchant_id,'advertised','isolated_fixture',true,CURRENT_DATE,8,'CAD');
 ASSERT (SELECT count(*)=1000 FROM price_signals WHERE observation_id=observation),'one signal per compatible purchase';
 ASSERT NOT EXISTS(SELECT 1 FROM price_signals WHERE observation_id=observation AND price_context_id=c2),'incompatible contexts';
 ASSERT NOT EXISTS(SELECT 1 FROM price_signals WHERE observation_id=observation AND (status<>'to_verify' OR nature<>'indicative_price_signal')),'indicative only';
 UPDATE price_observations SET unit_price=unit_price WHERE id=observation;
 PERFORM price_radar_context(c1);
 ASSERT (SELECT count(*)=1000 FROM price_signals WHERE observation_id=observation),'radar restart duplicates';
 INSERT INTO price_observations(id,observation_key,price_context_id,merchant_id,kind,source,identity_confirmed,observed_on,unit_price,currency,usage_rights)
 VALUES(blocked,key_prefix||':blocked',c1,r.merchant_id,'advertised','isolated_fixture',true,CURRENT_DATE,7,'CAD','not_authorized');
 ASSERT NOT EXISTS(SELECT 1 FROM price_signals WHERE observation_id=blocked),'unauthorized source';
 INSERT INTO product_source_lookups(source,gtin,found,payload,fetched_at,license)
 SELECT key_prefix,p.gtin,false,'{}',now(),'isolated_test' FROM products p WHERE p.id=base.product_id;
 result:=plan_price_watch(CURRENT_DATE);
 ASSERT NOT EXISTS(SELECT 1 FROM jobs WHERE idempotency_key='price_collect:'||c1||':'||CURRENT_DATE),'fresh knowledge avoids collection';
 ASSERT (SELECT (content->>'source_cache_hits')::integer>0 FROM receipt_knowledge WHERE knowledge_type='price_watch' AND scope_key=c1::text),'source cache reused';
 PERFORM plan_price_watch(CURRENT_DATE+1);
 PERFORM plan_price_watch(CURRENT_DATE+1);
 ASSERT (SELECT count(*)=1 FROM jobs WHERE idempotency_key='price_collect:'||c1||':'||(CURRENT_DATE+1)),'1000 purchases one task despite restart';
 ASSERT (SELECT (metrics->>'purchases')::integer=1000 AND (metrics->>'ai_calls')::integer=0 AND (metrics->>'external_calls')::integer=0 AND status='blocked' FROM jobs WHERE idempotency_key='price_collect:'||c1||':'||(CURRENT_DATE+1)),'shared task no external or AI';
 ASSERT (SELECT count(*)=1 FROM jobs WHERE idempotency_key='price_collect:'||c2||':'||(CURRENT_DATE+1)),'separate context task';
 PERFORM plan_price_watch(CURRENT_DATE+31);
 ASSERT NOT EXISTS(SELECT 1 FROM price_watches WHERE price_context_id IN(c1,c2) AND status='watching'),'expired purchases';
 ASSERT NOT EXISTS(SELECT 1 FROM jobs WHERE idempotency_key='price_collect:'||c1||':'||(CURRENT_DATE+31)),'expired no task';
 ASSERT price_watch_deadline(NULL,CURRENT_DATE,'store') IS NULL,'missing policy no 30 days';
 ASSERT price_watch_deadline(r.merchant_id,CURRENT_DATE,'online') IS NULL,'unsupported channel unknown';
 RAISE EXCEPTION 'isolated_tests_passed';
 EXCEPTION WHEN raise_exception THEN
 IF SQLERRM<>'isolated_tests_passed' THEN RAISE; END IF;
 END;
 RAISE NOTICE 'PASS: 15 Radar/Watch integration assertions; all fixtures rolled back';
END $$;

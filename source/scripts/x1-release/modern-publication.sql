-- Executed inside a transaction that is unconditionally rolled back by the test.
-- No provider transport: operator seeds a synthetic, already settled dispatch and its ledger.
DO $test$
DECLARE c public.price_contexts%ROWTYPE; w record; ctx uuid; match_id uuid; quota uuid; task uuid:=gen_random_uuid(); obs uuid; fiche uuid; p jsonb; res jsonb; n integer; total numeric; g text; provider_name constant text:='bluecart_walmart_ca';
BEGIN
 IF current_database()<>'dealscan_x29' THEN RAISE EXCEPTION 'isolated database required'; END IF;
 IF (SELECT enabled FROM public.launch_pilot_control WHERE singleton) IS DISTINCT FROM false THEN RAISE EXCEPTION 'pilot unexpectedly enabled'; END IF;
 IF (public.ds_walmart_prepare('X30_TEST',clock_timestamp(),1)->>'status') IS DISTINCT FROM 'disabled' THEN RAISE EXCEPTION 'closed dispatch gate'; END IF;
 IF (public.ds_walmart_publish(task,1,gen_random_uuid(),'{}')->>'status') IS DISTINCT FROM 'publication_disabled' THEN RAISE EXCEPTION 'closed publication gate'; END IF;
 SELECT pc.* INTO STRICT c FROM public.price_contexts pc WHERE pc.id=(SELECT price_context_id FROM public.price_watches LIMIT 1);
 SELECT gtin INTO STRICT g FROM public.products WHERE id=c.product_id;
 UPDATE public.merchants SET official_domain='walmart.ca' WHERE id=c.merchant_id;
 INSERT INTO public.price_contexts(context_key,merchant_id,product_id,variant_key,country,currency,seller,zone_key,channel,is_complete)
 VALUES('X30_SYNTHETIC_ONLINE',c.merchant_id,c.product_id,c.variant_key,'CA','CAD','merchant','online','online',true) RETURNING id INTO ctx;
 INSERT INTO public.merchant_product_matches(merchant_id,product_id,provider,variant_key,merchant_ref,title,gtin,evidence)
 VALUES(c.merchant_id,c.product_id,provider_name,c.variant_key,'123456','X30 synthetic',g,'{"synthetic":true}') RETURNING id INTO match_id;
 INSERT INTO public.product_source_lookups(source,gtin,found,payload,license)
 VALUES(provider_name,'match:'||g,true,jsonb_build_object('status','confirmed','upc',g,'item_id','123456','variant_key',c.variant_key,'title','X30 synthetic'),'synthetic-only');
 INSERT INTO public.watch_observation_links(watch_id,observation_context_id,match_id,purchase_channel,observation_channel,basis)
 SELECT id,ctx,match_id,c.channel,'online','{"synthetic":true}' FROM public.price_watches;
 INSERT INTO public.ds_ident_quota(provider,account_ref,starts_at,ends_at,credit_cap,used,enabled)
 VALUES('bluecart','X30_SYNTHETIC',now()-interval '1 hour',now()+interval '1 hour',10,1,true) RETURNING id INTO quota;
 UPDATE public.launch_pilot_control SET enabled=true,collection_enabled=true,collection_publish=true,collection_expires_at=now()+interval '1 hour',collection_quota_id=quota,collection_max_calls=1,collection_internal_rights_ref='X30 synthetic only' WHERE singleton;
 INSERT INTO public.launch_user_display_rights VALUES(provider_name,'X30 synthetic only',now()+interval '1 hour');
 INSERT INTO public.engine_controls(engine_key,details) VALUES('pricing_scope','{"commercial_sharing":true}') ON CONFLICT(engine_key) DO UPDATE SET details=public.engine_controls.details||excluded.details;
 INSERT INTO public.price_collection_tasks(id,cycle,collection_key,provider,budget_key,merchant,gtin,store,scope,item_id,indicative,watch_count,cost,status,attempts,max_attempts,credits_spent,outcome)
 VALUES(task,current_date,'pe23:'||ctx,provider_name,'bluecart_budget','walmart.ca',g,NULL,'online','123456',true,3,1,'done',1,1,1,'billing_settled');
 INSERT INTO public.pe22_task_watch_bindings(task_id,user_id,watch_id,context_id) SELECT task,user_id,id,ctx FROM public.price_watches;
 INSERT INTO public.pe22_dispatches(task_id,attempt,worker,state,reserved,charged,shared_quota_id) VALUES(task,1,'X30_TEST','settled',1,1,quota);
 INSERT INTO public.pe33_ledger(task_id,attempt,rate,reserved_cad,actual_cad,state) VALUES(task,1,0,0,0,'settled');
 p:=jsonb_build_object('task_id',task,'attempt',1,'provider',provider_name,'item_id','123456','gtin',g,'variant_key',c.variant_key,'seller','merchant','zone_key','online','channel','online','currency','CAD','usage_rights','internal_use_and_mutualization','kind','advertised','available',true,'unit_price',5,'fetched_at',clock_timestamp());
 -- Bad proof and missing sharing rights must not publish, even after a synthetic settlement.
 IF public.launch_publish_reviewed(task,1,ctx,p||'{"item_id":"999"}') IS NOT NULL THEN RAISE EXCEPTION 'wrong item published'; END IF;
 UPDATE public.launch_user_display_rights SET valid_until=now()-interval '1 minute' WHERE launch_user_display_rights.provider='bluecart_walmart_ca';
 IF (public.ds_walmart_publish(task,1,ctx,p)->>'status') IS DISTINCT FROM 'publication_disabled' THEN RAISE EXCEPTION 'expired rights accepted'; END IF;
 UPDATE public.launch_user_display_rights SET valid_until=now()+interval '1 hour' WHERE launch_user_display_rights.provider='bluecart_walmart_ca';
 res:=public.ds_walmart_publish(task,1,ctx,p);
 IF res->>'status' IS DISTINCT FROM 'opportunity_opened' THEN RAISE EXCEPTION 'modern publication refused: %',res; END IF;
 SELECT observation_id INTO STRICT obs FROM public.launch_publication_journal WHERE task_id=task AND attempt=1;
 SELECT count(*),sum(potential_amount) INTO n,total FROM public.refund_opportunities WHERE evidence->>'observation_id'=obs::text AND status='to_confirm_in_store';
 IF n<>3 OR total IS DISTINCT FROM 12.50::numeric THEN RAISE EXCEPTION 'wrong modern opportunities: % / %',n,total; END IF;
 IF (public.ds_walmart_publish(task,1,ctx,p)->>'status') IS DISTINCT FROM 'price_recorded_no_new_opportunity' THEN RAISE EXCEPTION 'publication retry not idempotent'; END IF;
 IF (SELECT count(*) FROM public.launch_publication_journal WHERE task_id=task)<>1 THEN RAISE EXCEPTION 'duplicate publication'; END IF;
 FOR w IN SELECT id,user_id,potential_amount FROM public.refund_opportunities WHERE evidence->>'observation_id'=obs::text LOOP
  IF (public.ds_x1_declare_refund(w.id,gen_random_uuid(),w.potential_amount,false)->>'status') IS DISTINCT FROM 'not_found' THEN RAISE EXCEPTION 'wrong owner accepted'; END IF;
  IF (public.ds_x1_declare_refund(w.id,w.user_id,w.potential_amount,false)->>'status') IS DISTINCT FROM 'refunded' THEN RAISE EXCEPTION 'refund declaration failed'; END IF;
  IF (public.ds_x1_declare_refund(w.id,w.user_id,w.potential_amount,false)->>'status') IS DISTINCT FROM 'already_refunded' THEN RAISE EXCEPTION 'duplicate refund accepted'; END IF;
 END LOOP;
 SELECT sum(received_amount) INTO total FROM public.refund_opportunities WHERE evidence->>'observation_id'=obs::text AND status='refunded';
 IF total IS DISTINCT FROM 12.50::numeric THEN RAISE EXCEPTION 'wrong received amount: %',total; END IF;
END $test$;

INSERT INTO public.price_collection_tasks VALUES(md5('t')::uuid,current_date,'pe23:test','bluecart_walmart_ca');
INSERT INTO public.pe22_task_watch_bindings VALUES(md5('t')::uuid,md5('u1')::uuid,md5('w1')::uuid,md5('c')::uuid),(md5('t')::uuid,md5('u2')::uuid,md5('w2')::uuid,md5('c')::uuid);
INSERT INTO public.launch_publication_journal VALUES(md5('t')::uuid,'{"provider":"bluecart_walmart_ca"}');
INSERT INTO public.price_watches VALUES('00000000-0000-0000-0000-000000000001',md5('u1')::uuid,true),('00000000-0000-0000-0000-000000000002',md5('u2')::uuid,true),('00000000-0000-0000-0000-000000000003',md5('u1')::uuid,true),('00000000-0000-0000-0000-000000000004',md5('u2')::uuid,true);
INSERT INTO public.monitoring_authorizations SELECT id,user_id,NULL,clock_timestamp() FROM public.price_watches WHERE id<>'00000000-0000-0000-0000-000000000004';
DO $$ BEGIN
 IF public.ds_x1_sharing_allowed('bluecart_walmart_ca') OR public.ds_x1_task_sharing_allowed(md5('t')::uuid) THEN RAISE EXCEPTION 'sharing without rights'; END IF;
 IF public.pe22_dispatch(md5('t')::uuid,'w',1) THEN RAISE EXCEPTION 'dispatch allowed'; END IF;
 IF public.launch_publish_reviewed(md5('t')::uuid,1,md5('c')::uuid,'{}') IS NOT NULL THEN RAISE EXCEPTION 'publish allowed'; END IF;
 IF (public.ds_walmart_prepare('w',now(),1)->>'extra')::int<>1 THEN RAISE EXCEPTION 'unexpected same-owner scope'; END IF;
 IF has_function_privilege('anon','public.ds_x1_mutualization_summary(date)','EXECUTE') OR has_function_privilege('authenticated','public.ds_x1_mutualization_summary(date)','EXECUTE') OR NOT has_function_privilege('service_role','public.ds_x1_mutualization_summary(date)','EXECUTE') OR has_function_privilege('service_role','public.ds_x1_sharing_allowed(text)','EXECUTE') THEN RAISE EXCEPTION 'bad grants'; END IF;
 RAISE NOTICE 'PASS: default deny, same owner only, permissions';
END $$;
INSERT INTO public.launch_user_display_rights VALUES('bluecart_walmart_ca','lab-only',clock_timestamp()+interval '1 day');
DO $$ BEGIN
 IF public.ds_x1_sharing_allowed('bluecart_walmart_ca') THEN RAISE EXCEPTION 'missing switch accepted'; END IF;
END $$;
UPDATE public.engine_controls SET details='{"commercial_sharing":true}' WHERE engine_key='pricing_scope';
DO $$ BEGIN
 IF NOT public.ds_x1_task_sharing_allowed(md5('t')::uuid) OR NOT public.pe22_dispatch(md5('t')::uuid,'w',1) THEN RAISE EXCEPTION 'valid shared task refused'; END IF;
 IF public.ds_x1_sharing_allowed('scavio_walmart_ca') OR public.ds_x1_sharing_allowed(NULL) THEN RAISE EXCEPTION 'provider leak'; END IF;
 IF (public.ds_walmart_prepare('w',now(),1)->>'extra')::int<>2 THEN RAISE EXCEPTION 'unauthorized watch linked'; END IF;
 IF public.launch_publish_reviewed(md5('t')::uuid,1,md5('c')::uuid,'{}') IS NULL OR public.launch_open_opportunity(md5('t')::uuid,md5('w')::uuid) IS NULL THEN RAISE EXCEPTION 'valid rights refused'; END IF;
 RAISE NOTICE 'PASS: current rights, provider isolation, unauthorized watch excluded';
END $$;
UPDATE public.launch_user_display_rights SET valid_until=clock_timestamp()-interval '1 second';
DO $$ BEGIN
 IF public.pe22_dispatch(md5('t')::uuid,'w',1) OR public.launch_publish_reviewed(md5('t')::uuid,1,md5('c')::uuid,'{}') IS NOT NULL OR public.launch_open_opportunity(md5('t')::uuid,md5('w')::uuid) IS NOT NULL THEN RAISE EXCEPTION 'expired rights accepted'; END IF;
 RAISE NOTICE 'PASS: expired rights denied before dispatch and publication';
END $$;
UPDATE public.launch_user_display_rights SET valid_until=clock_timestamp()+interval '1 day';
UPDATE public.launch_pilot_control SET collection_internal_rights_ref=NULL;
DO $$ BEGIN
 IF public.ds_x1_sharing_allowed('bluecart_walmart_ca') THEN RAISE EXCEPTION 'missing internal rights accepted'; END IF;
END $$;
UPDATE public.launch_pilot_control SET collection_internal_rights_ref='lab-only';

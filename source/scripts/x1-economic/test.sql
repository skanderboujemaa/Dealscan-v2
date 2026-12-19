DO $$ BEGIN
 IF has_function_privilege('service_role','public.ds_ident_reconcile(uuid,integer,integer,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'unsafe runtime reconciliation allowed'; END IF;
 IF has_function_privilege('anon','public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text)','EXECUTE') OR has_function_privilege('authenticated','public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'public reserve'; END IF;
 IF NOT has_function_privilege('service_role','public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text)','EXECUTE') THEN RAISE EXCEPTION 'runtime reservation removed'; END IF;
 IF EXISTS(SELECT * FROM public.ds_ident_reserve_bound(md5('grant1')::uuid,md5('wrong')::uuid,'00036000566178','search',NULL,NULL)) THEN RAISE EXCEPTION 'wrong owner'; END IF;
 IF (SELECT committed FROM public.pe33_budget WHERE id=1)<>0 THEN RAISE EXCEPTION 'unexpected debit'; END IF;
 RAISE NOTICE 'PASS: permissions, owner and no debit';
END $$;

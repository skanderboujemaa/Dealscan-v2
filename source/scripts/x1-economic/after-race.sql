DO $$ DECLARE winner uuid; next_id uuid; next_user uuid; BEGIN
 IF (SELECT count(*) FROM public.ds_ident_attempt)<>1 OR (SELECT committed FROM public.pe33_budget WHERE id=1)<>1 THEN RAISE EXCEPTION 'duplicate reservation or debit'; END IF;
 SELECT grant_id INTO winner FROM public.ds_ident_attempt;
 SELECT id,user_id INTO next_id,next_user FROM public.ds_ident_grant WHERE id<>winner LIMIT 1;
 UPDATE public.ds_ident_attempt SET state='uncertain';
 IF EXISTS(SELECT * FROM public.ds_ident_reserve_bound(next_id,next_user,'00036000566178','search',NULL,NULL)) THEN RAISE EXCEPTION 'uncertain reservation bypass'; END IF;
 IF (SELECT committed FROM public.pe33_budget WHERE id=1)<>1 THEN RAISE EXCEPTION 'uncertain debit changed'; END IF;
 -- Simulated authoritative settlement, not an aggregate-counter reconciliation.
 UPDATE public.ds_ident_attempt SET state='settled',actual_credits=1;
 IF NOT EXISTS(SELECT * FROM public.ds_ident_reserve_bound(next_id,next_user,'00036000566178','search',NULL,NULL)) THEN RAISE EXCEPTION 'settled should allow next reservation'; END IF;
 IF (SELECT committed FROM public.pe33_budget WHERE id=1)<>2 THEN RAISE EXCEPTION 'second debit missing'; END IF;
 RAISE NOTICE 'PASS: concurrent cap; uncertainty blocks; settlement allows next';
END $$;

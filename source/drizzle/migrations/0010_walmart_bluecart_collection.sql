-- Candidate for DEV 0f885cc. Install atomically as owner, NOT production.
-- Quota units are provider credits, not CAD. Existing quota is shared; no new account balance is invented.
ALTER TABLE public.launch_pilot_control ADD COLUMN collection_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN collection_quota_id uuid REFERENCES public.ds_ident_quota(id),
 ADD COLUMN collection_expires_at timestamptz,
 ADD COLUMN collection_free_evidence text,
 ADD COLUMN collection_max_calls integer NOT NULL DEFAULT 0 CHECK(collection_max_calls BETWEEN 0 AND 5),
 ADD COLUMN collection_publish boolean NOT NULL DEFAULT false,
 ADD COLUMN collection_internal_rights_ref text;
ALTER TABLE public.pe22_dispatches ADD COLUMN shared_quota_id uuid REFERENCES public.ds_ident_quota(id);
ALTER TABLE public.pe33_rates DROP CONSTRAINT pe33_rates_cad_per_credit_check;
ALTER TABLE public.pe33_rates ADD CONSTRAINT pe33_rates_cad_per_credit_check CHECK(cad_per_credit::text NOT IN ('NaN','Infinity','-Infinity') AND (cad_per_credit>0 OR (provider='bluecart_walmart_ca' AND cad_per_credit=0)));
-- Serialize phases: the existing identification reconciliation uses account-counter deltas.
ALTER FUNCTION public.ds_ident_reserve_quota(uuid,uuid,text) RENAME TO ds_ident_reserve_quota_before_collection;
REVOKE ALL ON FUNCTION public.ds_ident_reserve_quota_before_collection(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ds_ident_reserve_quota(p_grant uuid,p_user uuid,p_operation text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.ds_ident_grant%ROWTYPE; cfg public.launch_pilot_control%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO g FROM public.ds_ident_grant WHERE id=p_grant;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF g.provider='bluecart' THEN
  SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton FOR UPDATE;
  IF cfg.collection_enabled OR (cfg.collection_quota_id IS NOT NULL AND g.quota_id IS DISTINCT FROM cfg.collection_quota_id)
   OR EXISTS(SELECT 1 FROM public.pe22_dispatches d JOIN public.price_collection_tasks t ON t.id=d.task_id WHERE t.provider='bluecart_walmart_ca' AND d.state IN ('dispatched','uncertain')) THEN RETURN NULL; END IF;
 END IF;
 RETURN public.ds_ident_reserve_quota_before_collection(p_grant,p_user,p_operation);
END $$;
REVOKE ALL ON FUNCTION public.ds_ident_reserve_quota(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
-- New BlueCart dispatch guard. Existing paid/Scavio path unchanged; BlueCart restricted to one pilot watch and shared account.
ALTER FUNCTION public.pe22_dispatch(uuid,text,integer) RENAME TO pe22_dispatch_before_shared_quota;
REVOKE ALL ON FUNCTION public.pe22_dispatch_before_shared_quota(uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pe22_dispatch(p_task uuid,p_worker text,p_attempt integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.pe33_budget%ROWTYPE; t public.price_collection_tasks%ROWTYPE; cfg public.launch_pilot_control%ROWTYPE; q public.ds_ident_quota%ROWTYPE;
BEGIN
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 IF t.provider<>'bluecart_walmart_ca' THEN RETURN public.pe22_dispatch_before_shared_quota(p_task,p_worker,p_attempt); END IF;
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton FOR UPDATE;
 IF NOT b.enabled OR b.cap<>0 OR b.committed<>0 OR NOT cfg.enabled OR NOT cfg.collection_enabled OR cfg.collection_expires_at IS NULL OR cfg.collection_expires_at<=clock_timestamp()
  OR nullif(btrim(cfg.collection_free_evidence),'') IS NULL OR t.cost<>1 OR cfg.watch_id IS NULL OR cfg.collection_max_calls=0 THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.pe33_rates WHERE provider=t.provider AND cad_per_credit=0) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings WHERE task_id=t.id AND watch_id=cfg.watch_id)
  OR EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings WHERE task_id=t.id AND watch_id<>cfg.watch_id) THEN RETURN false; END IF;
 SELECT * INTO q FROM public.ds_ident_quota WHERE id=cfg.collection_quota_id FOR UPDATE;
 IF NOT FOUND OR NOT q.enabled OR q.provider<>'bluecart' OR clock_timestamp()<q.starts_at OR clock_timestamp()>=q.ends_at OR q.used::bigint+1>q.credit_cap THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_quota x WHERE x.provider='bluecart' AND x.enabled AND x.id<>q.id AND x.starts_at<clock_timestamp() AND x.ends_at>clock_timestamp()) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_grant g WHERE g.provider='bluecart' AND g.enabled AND g.expires_at>now()) OR EXISTS(SELECT 1 FROM public.ds_ident_attempt a JOIN public.ds_ident_grant g ON g.id=a.grant_id WHERE g.provider='bluecart' AND a.state IN ('reserved','uncertain')) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.pe22_dispatches d JOIN public.price_collection_tasks x ON x.id=d.task_id WHERE x.provider=t.provider AND d.state IN ('dispatched','uncertain')) THEN RETURN false; END IF;
 IF (SELECT count(*) FROM public.pe22_dispatches WHERE shared_quota_id=q.id)>=cfg.collection_max_calls THEN RETURN false; END IF;
 IF NOT public.pe22_dispatch_before_shared_quota(p_task,p_worker,p_attempt) THEN RETURN false; END IF;
 UPDATE public.pe22_dispatches SET shared_quota_id=q.id WHERE task_id=p_task AND attempt=p_attempt;
 UPDATE public.ds_ident_quota SET used=used+1 WHERE id=q.id;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.pe22_dispatch(uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pe22_dispatch(uuid,text,integer) TO service_role;
-- Reuse native settlement AND reconciliation: a confirmed charge adjusts the same quota exactly once.
CREATE FUNCTION public.ds_shared_collection_settle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actual numeric;
BEGIN
 IF OLD.shared_quota_id IS NULL OR OLD.state='settled' OR NEW.state<>'settled' THEN RETURN NEW; END IF;
 actual:=NEW.charged;
 IF actual IS NULL OR actual::text IN ('NaN','Infinity','-Infinity') OR actual<0 OR actual<>trunc(actual) OR actual>2147483647 THEN RAISE EXCEPTION 'invalid provider credit settlement'; END IF;
 UPDATE public.ds_ident_quota SET used=used-OLD.reserved::integer+actual::integer,
  enabled=enabled AND actual<=OLD.reserved AND used-OLD.reserved::integer+actual<=credit_cap WHERE id=OLD.shared_quota_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing shared quota'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ds_shared_collection_settle() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER ds_shared_collection_settle AFTER UPDATE OF state ON public.pe22_dispatches FOR EACH ROW EXECUTE FUNCTION public.ds_shared_collection_settle();
-- One explicitly authorized pilot watch; never claim an unrelated queued task.
CREATE FUNCTION public.ds_walmart_prepare(p_worker text,p_started timestamptz,p_remaining integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cfg public.launch_pilot_control%ROWTYPE; b public.pe33_budget%ROWTYPE; w public.price_watches%ROWTYPE; c public.price_contexts%ROWTYPE; t public.price_collection_tasks%ROWTYPE; m record; cycle_date date;
BEGIN
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton FOR UPDATE;
 IF NOT cfg.enabled OR NOT cfg.collection_enabled OR cfg.collection_expires_at IS NULL OR cfg.collection_expires_at<=clock_timestamp() OR NOT b.enabled OR b.cap<>0 OR b.committed<>0 OR p_worker IS NULL OR btrim(p_worker)='' OR length(p_worker)>100 OR p_remaining IS NULL OR p_remaining<1 THEN RETURN jsonb_build_object('status','disabled'); END IF;
 SELECT * INTO w FROM public.price_watches WHERE id=cfg.watch_id;
 IF NOT FOUND OR NOT w.identity_confirmed THEN RETURN jsonb_build_object('status','watch_missing'); END IF;
 SELECT * INTO c FROM public.price_contexts WHERE id=w.price_context_id;
 IF NOT FOUND OR NOT c.is_complete OR btrim(c.variant_key)='' OR c.country<>'CA' OR c.currency<>'CAD' OR c.channel<>'online' OR c.seller<>'merchant' OR c.zone_key !~ '^store:[0-9]+$' THEN RETURN jsonb_build_object('status','context_unqualified'); END IF;
 SELECT p.gtin,l.payload->>'item_id' AS item_id,l.payload->>'title' AS title INTO m FROM public.products p JOIN public.merchants me ON me.id=c.merchant_id JOIN public.product_source_lookups l ON l.source='bluecart_walmart_ca' AND l.gtin='match:'||p.gtin AND l.found WHERE p.id=c.product_id AND me.official_domain='walmart.ca' AND l.payload->>'status'='confirmed' AND l.payload->>'upc'=p.gtin AND l.payload->>'variant_key'=c.variant_key AND l.payload->>'item_id' ~ '^[0-9]{1,30}$' AND nullif(btrim(l.payload->>'title'),'') IS NOT NULL AND l.fetched_at BETWEEN now()-interval '24 hours' AND now();
 IF NOT FOUND THEN RETURN jsonb_build_object('status','merchant_mapping_missing'); END IF;
 BEGIN
 IF NOT public.pe38_activate_watch(w.user_id,w.id) THEN RETURN jsonb_build_object('status','watch_unauthorized'); END IF;
 IF NOT public.pe23_balance_snapshot('bluecart_walmart_ca',p_started,p_remaining) THEN RAISE EXCEPTION USING ERRCODE='PZ002', MESSAGE='balance_refused'; END IF;
 cycle_date:=((now() AT TIME ZONE 'America/Toronto')-interval '6 hours')::date;
 INSERT INTO public.price_collection_tasks(cycle,collection_key,provider,budget_key,merchant,gtin,store,scope,item_id,indicative,watch_count,cost,max_attempts)
 VALUES(cycle_date,'pe23:'||c.id,'bluecart_walmart_ca','bluecart_budget','walmart.ca',m.gtin,substring(c.zone_key from 7),'local',m.item_id,true,1,1,1) ON CONFLICT(cycle,collection_key) DO NOTHING;
 SELECT * INTO t FROM public.price_collection_tasks WHERE cycle=cycle_date AND collection_key='pe23:'||c.id FOR UPDATE;
 IF NOT FOUND OR t.provider<>'bluecart_walmart_ca' OR t.item_id<>m.item_id OR t.gtin<>m.gtin OR t.store<>substring(c.zone_key from 7) OR t.attempts<>0 OR t.max_attempts<>1 OR t.status NOT IN ('queued','blocked_budget') OR t.run_after>now() THEN RAISE EXCEPTION USING ERRCODE='PZ002', MESSAGE='task_not_available'; END IF;
 IF EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings WHERE task_id=t.id AND watch_id<>w.id) THEN RAISE EXCEPTION USING ERRCODE='PZ002', MESSAGE='scope_conflict'; END IF;
 INSERT INTO public.pe22_task_watch_bindings(task_id,user_id,watch_id,context_id) VALUES(t.id,w.user_id,w.id,c.id) ON CONFLICT DO NOTHING;
 UPDATE public.price_collection_tasks SET status='running',attempts=1,lease_owner=p_worker,lease_expires_at=now()+interval '150 seconds',updated_at=now() WHERE id=t.id;
 IF NOT public.pe22_dispatch(t.id,p_worker,1) THEN
  RAISE EXCEPTION USING ERRCODE='PZ001', MESSAGE='pilot dispatch refused';
 END IF;
 RETURN jsonb_build_object('status','dispatched','taskId',t.id,'attempt',1,'contextId',c.id,'itemId',m.item_id,'gtin',m.gtin,'title',m.title,'variantKey',c.variant_key,'store',t.store,'zoneKey',c.zone_key,'worker',p_worker);
 EXCEPTION WHEN SQLSTATE 'PZ001' THEN RETURN jsonb_build_object('status','dispatch_refused');
 WHEN SQLSTATE 'PZ002' THEN RETURN jsonb_build_object('status',SQLERRM);
 END;
END $$;
REVOKE ALL ON FUNCTION public.ds_walmart_prepare(text,timestamptz,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_walmart_prepare(text,timestamptz,integer) TO service_role;
-- Publication is a separate opt-in; never invent rights or bypass the existing refund checks.
CREATE FUNCTION public.ds_walmart_publish(p_task uuid,p_attempt integer,p_context uuid,p_proof jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cfg public.launch_pilot_control%ROWTYPE; obs uuid; opportunity uuid;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton FOR UPDATE;
 IF NOT cfg.enabled OR NOT cfg.collection_enabled OR cfg.collection_expires_at IS NULL OR cfg.collection_expires_at<=clock_timestamp() OR NOT cfg.collection_publish OR nullif(btrim(cfg.collection_internal_rights_ref),'') IS NULL OR NOT EXISTS(SELECT 1 FROM public.launch_user_display_rights WHERE provider='bluecart_walmart_ca' AND valid_until>clock_timestamp()) THEN RETURN jsonb_build_object('status','publication_disabled'); END IF;
 IF NOT EXISTS(SELECT 1 FROM public.pe22_dispatches d JOIN public.pe22_task_watch_bindings x ON x.task_id=d.task_id WHERE d.task_id=p_task AND d.attempt=p_attempt AND d.shared_quota_id=cfg.collection_quota_id AND x.watch_id=cfg.watch_id AND x.context_id=p_context AND d.state='settled' AND d.charged<=d.reserved) THEN RETURN jsonb_build_object('status','publication_scope_refused'); END IF;
 obs:=public.launch_publish_reviewed(p_task,p_attempt,p_context,p_proof);
 IF obs IS NULL THEN RETURN jsonb_build_object('status','publication_refused'); END IF;
 opportunity:=public.launch_open_opportunity(obs,cfg.watch_id);
 RETURN jsonb_build_object('status',CASE WHEN opportunity IS NULL THEN 'price_recorded_no_new_opportunity' ELSE 'opportunity_opened' END);
END $$;
REVOKE ALL ON FUNCTION public.ds_walmart_publish(uuid,integer,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_walmart_publish(uuid,integer,uuid,jsonb) TO service_role;

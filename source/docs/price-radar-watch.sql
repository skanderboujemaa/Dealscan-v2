-- No external network activity. All commercial writes stay server-only.
CREATE OR REPLACE FUNCTION public.price_watch_deadline(p_merchant uuid, p_purchase date, p_channel text)
RETURNS date LANGUAGE sql STABLE SET search_path=public AS $$
 SELECT CASE WHEN data->>'post_purchase'='true' AND data->>'start'='purchase'
 AND jsonb_typeof(data->'days')='number' AND (data->>'days') ~ '^[0-9]+$'
 AND (data->>'days')::numeric BETWEEN 1 AND 3650
 AND jsonb_typeof(data->'channels')='array' AND (data->'channels') ? p_channel
 THEN p_purchase + (data->>'days')::integer END
 FROM policies WHERE merchant_id=p_merchant AND is_active
 ORDER BY version DESC, review_date DESC NULLS LAST, id LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.price_watch_deadline(uuid,date,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.price_watch_deadline(uuid,date,text) TO service_role;

CREATE OR REPLACE FUNCTION public.set_price_watch_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE d date;
BEGIN
 SELECT public.price_watch_deadline(r.merchant_id,NEW.purchase_date,c.channel) INTO d
 FROM receipts r LEFT JOIN price_contexts c ON c.id=NEW.price_context_id WHERE r.id=NEW.receipt_id;
 -- Required legacy column uses purchase date when unknown; status prohibits watching.
 NEW.watch_until := coalesce(d,NEW.purchase_date);
 NEW.status := CASE WHEN d IS NULL THEN 'policy_unknown' WHEN d < CURRENT_DATE THEN 'expired' ELSE 'watching' END;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.set_price_watch_policy() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_price_watch_policy() TO service_role;
CREATE TRIGGER price_watch_policy BEFORE INSERT OR UPDATE OF purchase_date,price_context_id,receipt_id ON public.price_watches
FOR EACH ROW EXECUTE FUNCTION public.set_price_watch_policy();
UPDATE public.price_watches SET purchase_date=purchase_date;

CREATE OR REPLACE FUNCTION public.price_radar_context(p_context uuid,p_cycle date DEFAULT CURRENT_DATE)
RETURNS integer LANGUAGE plpgsql SET search_path=public AS $$
DECLARE n integer;
BEGIN
 INSERT INTO price_signals(watch_id,observation_id,price_context_id,paid_unit_price,observed_unit_price,difference,nature,status)
 SELECT w.id,o.id,c.id,w.paid_unit_price,o.unit_price,round(w.paid_unit_price-o.unit_price,2),
 CASE WHEN o.kind='paid' THEN 'historical_ticket_signal' ELSE 'indicative_price_signal' END,'to_verify'
 FROM price_contexts c JOIN price_watches w ON w.price_context_id=c.id
 JOIN price_observations o ON o.price_context_id=c.id
 WHERE c.id=p_context AND c.is_complete AND w.identity_confirmed AND o.identity_confirmed
 AND w.status='watching' AND w.watch_until>=p_cycle AND w.purchase_date<=p_cycle
 AND o.currency=c.currency AND o.observed_on>w.purchase_date AND o.observed_on<=w.watch_until AND o.observed_on<=p_cycle
 AND round(o.unit_price*100)<round(w.paid_unit_price*100)
 AND o.usage_rights IN ('internal_signal_only','internal_use_and_mutualization')
 ON CONFLICT(watch_id,observation_id) DO UPDATE SET
 paid_unit_price=EXCLUDED.paid_unit_price,observed_unit_price=EXCLUDED.observed_unit_price,
 difference=EXCLUDED.difference,nature=EXCLUDED.nature,status='to_verify'
 WHERE price_signals.status='invalidated' OR price_signals.difference<>EXCLUDED.difference;
 GET DIAGNOSTICS n=ROW_COUNT;
 RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.price_radar_context(uuid,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.price_radar_context(uuid,date) TO service_role;

CREATE OR REPLACE FUNCTION public.on_price_observation()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
 UPDATE price_signals SET status='invalidated' WHERE observation_id=NEW.id AND
 (OLD.price_context_id IS DISTINCT FROM NEW.price_context_id OR OLD.unit_price IS DISTINCT FROM NEW.unit_price
 OR OLD.identity_confirmed IS DISTINCT FROM NEW.identity_confirmed OR OLD.usage_rights IS DISTINCT FROM NEW.usage_rights
 OR OLD.currency IS DISTINCT FROM NEW.currency OR OLD.observed_on IS DISTINCT FROM NEW.observed_on);
 END IF;
 PERFORM public.price_radar_context(NEW.price_context_id);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.on_price_observation() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.on_price_observation() TO service_role;
CREATE TRIGGER price_observation_radar AFTER INSERT OR UPDATE ON public.price_observations
FOR EACH ROW EXECUTE FUNCTION public.on_price_observation();

CREATE OR REPLACE FUNCTION public.plan_price_watch(p_cycle date DEFAULT CURRENT_DATE)
RETURNS jsonb LANGUAGE plpgsql SET search_path=public AS $$
DECLARE c record; fresh integer; known integer; created integer:=0; reused integer:=0; comparisons integer:=0; added integer; started timestamptz:=clock_timestamp();
BEGIN
 -- One transaction/cycle at a time, uniqueness also protects restarts.
 PERFORM pg_advisory_xact_lock(hashtext('dealscan_price_watch'));
 UPDATE price_watches w SET purchase_date=w.purchase_date FROM receipts r WHERE r.id=w.receipt_id;
 UPDATE price_watches SET status='expired' WHERE status='watching' AND watch_until<p_cycle;
 UPDATE jobs SET status='expired',next_action='cycle_expired',updated_at=now()
 WHERE kind='price_collect' AND status='blocked' AND deadline_at<=p_cycle::timestamptz;
 FOR c IN SELECT pc.id,pc.product_id,pc.currency,count(*) AS purchases
 FROM price_watches w JOIN price_contexts pc ON pc.id=w.price_context_id
 WHERE w.status='watching' AND w.identity_confirmed AND pc.is_complete
 AND w.purchase_date<=p_cycle AND w.watch_until>=p_cycle GROUP BY pc.id,pc.product_id,pc.currency LOOP
 comparisons:=comparisons+c.purchases;
 PERFORM public.price_radar_context(c.id,p_cycle);
 SELECT count(*) INTO fresh FROM price_observations WHERE price_context_id=c.id AND identity_confirmed
 AND currency=c.currency AND observed_on=p_cycle AND usage_rights IN ('internal_signal_only','internal_use_and_mutualization');
 SELECT count(*) INTO known FROM product_source_lookups l JOIN products p ON p.gtin=l.gtin
 WHERE p.id=c.product_id AND l.fetched_at>=p_cycle::timestamptz-interval '30 days' AND l.fetched_at<(p_cycle+1)::timestamptz;
 IF fresh>0 THEN reused:=reused+1;
 ELSE
 INSERT INTO jobs(kind,status,idempotency_key,run_after,deadline_at,checkpoint,next_action,metrics)
 VALUES('price_collect','blocked','price_collect:'||c.id||':'||p_cycle,p_cycle::timestamptz,(p_cycle+1)::timestamptz,
 'knowledge_checked','external_sources_not_authorized',jsonb_build_object('context_id',c.id,'cycle',p_cycle,'purchases',c.purchases,
 'knowledge_reused',known,'provider',NULL,'external_calls',0,'ai_calls',0,'cost_usd',0,'outcome','blocked_rights'))
 ON CONFLICT(idempotency_key) DO NOTHING;
 GET DIAGNOSTICS added=ROW_COUNT; created:=created+added;
 END IF;
 INSERT INTO receipt_knowledge(knowledge_type,scope_key,country,content,validation_status,version,times_reused,last_used_at)
 VALUES('price_watch',c.id::text,'CA',jsonb_build_object('cycle',p_cycle,'observations_reused',fresh,'source_cache_hits',known,
 'outcome',CASE WHEN fresh>0 THEN 'community_reused' ELSE 'blocked_rights' END,'external_calls',0,'ai_calls',0,'cost_usd',0,
 'duration_ms',round(extract(epoch FROM clock_timestamp()-started)*1000)),'validated',1,CASE WHEN fresh+known>0 THEN 1 ELSE 0 END,now())
 ON CONFLICT(knowledge_type,scope_key,version) DO UPDATE SET content=EXCLUDED.content,
 times_reused=receipt_knowledge.times_reused+CASE WHEN receipt_knowledge.content->>'cycle' IS DISTINCT FROM p_cycle::text THEN EXCLUDED.times_reused ELSE 0 END,last_used_at=now(),updated_at=now();
 END LOOP;
 RETURN jsonb_build_object('tasks_created',created,'contexts_reused',reused,'individual_comparisons',comparisons,'external_calls',0,'ai_calls',0,'cost_usd',0);
END $$;
REVOKE ALL ON FUNCTION public.plan_price_watch(date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.plan_price_watch(date) TO service_role;
CREATE INDEX IF NOT EXISTS price_watches_active_context_idx ON public.price_watches(price_context_id,watch_until) WHERE status='watching';
CREATE INDEX IF NOT EXISTS price_observations_context_date_idx ON public.price_observations(price_context_id,observed_on);
SELECT cron.schedule('dealscan-price-watch-daily','15 5 * * *','SELECT public.plan_price_watch();');

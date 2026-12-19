CREATE OR REPLACE FUNCTION public.on_price_observation()
RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$
DECLARE started timestamptz:=clock_timestamp();
BEGIN
 IF TG_OP='UPDATE' THEN
 UPDATE price_signals SET status='invalidated' WHERE observation_id=NEW.id AND
 (OLD.price_context_id IS DISTINCT FROM NEW.price_context_id OR OLD.unit_price IS DISTINCT FROM NEW.unit_price
 OR OLD.identity_confirmed IS DISTINCT FROM NEW.identity_confirmed OR OLD.usage_rights IS DISTINCT FROM NEW.usage_rights
 OR OLD.currency IS DISTINCT FROM NEW.currency OR OLD.observed_on IS DISTINCT FROM NEW.observed_on);
 END IF;
 PERFORM public.price_radar_context(NEW.price_context_id);
 IF NEW.price_context_id IS NOT NULL AND NEW.identity_confirmed AND NEW.usage_rights IN ('internal_signal_only','internal_use_and_mutualization') THEN
 INSERT INTO receipt_knowledge(knowledge_type,scope_key,country,content,validation_status,version)
 SELECT 'price_source',NEW.source||':'||NEW.price_context_id,c.country,
 jsonb_build_object('source',NEW.source,'context_id',NEW.price_context_id,'last_observed_on',NEW.observed_on,
 'reliability',NEW.reliability,'license',NEW.license,'usage_rights',NEW.usage_rights,'outcome','observation_received',
 'external_cost_usd',NULL,'external_response_ms',NULL,'local_duration_ms',round(extract(epoch FROM clock_timestamp()-started)*1000)),
 'validated',1 FROM price_contexts c WHERE c.id=NEW.price_context_id
 ON CONFLICT(knowledge_type,scope_key,version) DO UPDATE SET content=EXCLUDED.content,updated_at=now();
 UPDATE jobs SET status='completed',completed_at=now(),next_action=NULL,
 metrics=metrics||jsonb_build_object('outcome','observation_reused','source',NEW.source),updated_at=now()
 WHERE kind='price_collect' AND status='blocked'
 AND idempotency_key='price_collect:'||NEW.price_context_id||':'||NEW.observed_on
 AND EXISTS(SELECT 1 FROM price_contexts c WHERE c.id=NEW.price_context_id AND c.is_complete AND c.currency=NEW.currency);
 END IF;
 RETURN NEW;
END $$;

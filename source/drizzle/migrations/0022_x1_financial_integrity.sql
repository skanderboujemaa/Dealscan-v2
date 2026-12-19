-- X1 P0 candidate. No data rewrites, no provider calls. Apply only after validation.
-- PostgreSQL READ COMMITTED: one receipt row is the common lock for both payment paths.
BEGIN;
CREATE INDEX IF NOT EXISTS ds_x1_fiche_receipt ON public.refund_opportunities(receipt_id, user_id) WHERE status='refunded';
CREATE INDEX IF NOT EXISTS ds_x1_watch_receipt ON public.price_watches(receipt_id, user_id);
CREATE INDEX IF NOT EXISTS ds_x1_watch_scan ON public.price_watches(status,id);
CREATE INDEX IF NOT EXISTS ds_x1_fiche_expiry ON public.refund_opportunities(claim_deadline,id) WHERE status='to_confirm_in_store';

-- Fail closed on unknown ticket totals, mismatched owners/currencies, or unresolved overlap.
-- Existing overlaps are not rewritten. Conservative raw sum (no estimated deductions).
CREATE FUNCTION public.ds_x1_receipt_remaining(p_receipt uuid,p_user uuid,p_skip_fiche uuid DEFAULT NULL,p_skip_payment uuid DEFAULT NULL)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.receipts%ROWTYPE; declared numeric; paid numeric;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'x1_requires_read_committed' USING ERRCODE='25000'; END IF;
 SELECT * INTO r FROM public.receipts WHERE id=p_receipt AND user_id=p_user FOR UPDATE;
 IF NOT FOUND OR r.total_amount IS NULL OR r.total_amount::text IN ('NaN','Infinity','-Infinity') OR r.total_amount<0 OR r.duplicate_of_id IS NOT NULL OR r.duplicate_status IS DISTINCT FROM 'none' OR r.status IS DISTINCT FROM 'completed' THEN
   RAISE EXCEPTION 'x1_receipt_not_verified' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM public.refund_opportunities f WHERE f.receipt_id=r.id AND f.status='refunded' AND (f.user_id<>r.user_id OR f.currency IS DISTINCT FROM r.currency OR f.received_amount IS NULL OR f.received_amount::text IN ('NaN','Infinity','-Infinity') OR f.received_amount<=0 OR f.received_amount<>round(f.received_amount,2))) OR EXISTS(
 SELECT 1 FROM public.refund_payments p JOIN public.refund_claims c ON c.id=p.claim_id JOIN public.price_watches w ON w.id=c.watch_id WHERE w.receipt_id=r.id AND (p.user_id<>r.user_id OR c.user_id<>r.user_id OR w.user_id<>r.user_id OR c.currency IS DISTINCT FROM r.currency OR p.amount IS NULL OR p.amount::text IN ('NaN','Infinity','-Infinity') OR p.amount<=0 OR p.amount<>round(p.amount,2))) THEN
   RAISE EXCEPTION 'x1_receipt_reconciliation_required' USING ERRCODE='23514';
 END IF;
 SELECT coalesce(sum(f.received_amount),0) INTO declared FROM public.refund_opportunities f WHERE f.receipt_id=r.id AND f.status='refunded' AND f.id IS DISTINCT FROM p_skip_fiche;
 SELECT coalesce(sum(p.amount),0) INTO paid FROM public.refund_payments p JOIN public.refund_claims c ON c.id=p.claim_id JOIN public.price_watches w ON w.id=c.watch_id WHERE w.receipt_id=r.id AND p.id IS DISTINCT FROM p_skip_payment;
 RETURN greatest(0,round(r.total_amount,2)-declared-paid);
END $$;

CREATE FUNCTION public.ds_x1_guard_fiche() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cap numeric; prior numeric; r public.receipts%ROWTYPE;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF (NEW.id,NEW.watch_id,NEW.user_id,NEW.receipt_id,NEW.receipt_item_id,NEW.currency) IS DISTINCT FROM (OLD.id,OLD.watch_id,OLD.user_id,OLD.receipt_id,OLD.receipt_item_id,OLD.currency) THEN RAISE EXCEPTION 'x1_fiche_identity_immutable' USING ERRCODE='23514'; END IF;
   IF OLD.status='refunded' AND NEW.status<>'refunded' THEN RAISE EXCEPTION 'x1_refund_cannot_reopen' USING ERRCODE='23514'; END IF;
   IF OLD.status='refunded' AND NEW.received_amount IS NOT DISTINCT FROM OLD.received_amount THEN
     -- Prevent stale synchronization from overwriting history or evidence.
     IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'x1_refunded_immutable' USING ERRCODE='23514'; END IF;
     RETURN NEW;
   END IF;
 END IF;
 IF TG_OP='UPDATE' THEN NEW.updated_at:=greatest(clock_timestamp(),OLD.updated_at+interval '1 microsecond'); END IF;
 IF NEW.status<>'refunded' THEN
   IF NEW.received_amount IS NOT NULL OR NEW.received_at IS NOT NULL THEN RAISE EXCEPTION 'x1_unconfirmed_money' USING ERRCODE='23514'; END IF;
   RETURN NEW;
 END IF;
 IF NEW.received_amount IS NULL OR NEW.received_amount::text IN ('NaN','Infinity','-Infinity') OR NEW.received_amount<=0 OR NEW.received_amount<>round(NEW.received_amount,2) OR NEW.received_at IS NULL THEN RAISE EXCEPTION 'x1_invalid_amount' USING ERRCODE='23514'; END IF;
 cap:=public.ds_x1_receipt_remaining(NEW.receipt_id,NEW.user_id,NEW.id,NULL);
 SELECT * INTO STRICT r FROM public.receipts WHERE id=NEW.receipt_id;
 IF r.currency IS DISTINCT FROM NEW.currency OR NOT EXISTS(SELECT 1 FROM public.price_watches w WHERE w.id=NEW.watch_id AND w.user_id=NEW.user_id AND w.receipt_id=NEW.receipt_id AND w.receipt_item_id=NEW.receipt_item_id) THEN RAISE EXCEPTION 'x1_fiche_context_mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.refund_claims c JOIN public.refund_payments p ON p.claim_id=c.id WHERE c.watch_id=NEW.watch_id) THEN RAISE EXCEPTION 'x1_overlap_requires_reconciliation' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
   NEW.history:=coalesce(OLD.history,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('at',NEW.updated_at,'event',CASE WHEN OLD.status='refunded' THEN 'corrected' ELSE 'refunded' END,'price',NULL,'amount',NEW.received_amount));
 ELSE
   NEW.history:=coalesce(NEW.history,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('at',NEW.updated_at,'event','refunded','price',NULL,'amount',NEW.received_amount));
 END IF;
 IF NEW.received_amount>cap THEN RAISE EXCEPTION 'x1_receipt_cap' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ds_x1_guard_fiche BEFORE INSERT OR UPDATE ON public.refund_opportunities FOR EACH ROW EXECUTE FUNCTION public.ds_x1_guard_fiche();

-- Atomic audit for every new declaration or correction, including direct service writes.
CREATE FUNCTION public.ds_x1_audit_fiche() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE previous numeric; ev text; old_status text;
BEGIN
 IF NEW.status<>'refunded' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.status='refunded' AND NEW.received_amount IS NOT DISTINCT FROM OLD.received_amount THEN RETURN NEW; END IF;
   previous:=OLD.received_amount; old_status:=OLD.status;
 END IF;
 ev:=CASE WHEN old_status='refunded' THEN 'refund.declared_corrected' ELSE 'refund.declared_received' END;
 INSERT INTO public.audit_log(actor_id,action,entity,entity_id,details) VALUES(NEW.user_id,ev,'refund_opportunity',NEW.id,jsonb_build_object('amount',NEW.received_amount,'previous_amount',previous,'previous_status',old_status,'potential_amount',NEW.potential_amount));
 RETURN NEW;
END $$;
CREATE TRIGGER ds_x1_audit_fiche AFTER INSERT OR UPDATE ON public.refund_opportunities FOR EACH ROW EXECUTE FUNCTION public.ds_x1_audit_fiche();

-- Payment ledger guard uses the SAME receipt lock; preserves idempotent replays.
CREATE FUNCTION public.ds_x1_guard_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.refund_claims%ROWTYPE; w public.price_watches%ROWTYPE; r public.receipts%ROWTYPE; cap numeric; used numeric;
BEGIN
 IF TG_OP='UPDATE' THEN IF NEW IS DISTINCT FROM OLD THEN RAISE EXCEPTION 'x1_payment_immutable' USING ERRCODE='23514'; END IF; RETURN NEW; END IF;
 SELECT * INTO STRICT c FROM public.refund_claims WHERE id=NEW.claim_id;
 SELECT * INTO STRICT w FROM public.price_watches WHERE id=c.watch_id;
 cap:=public.ds_x1_receipt_remaining(w.receipt_id,w.user_id,NULL,NULL);
 SELECT * INTO STRICT c FROM public.refund_claims WHERE id=NEW.claim_id FOR UPDATE;
 SELECT * INTO STRICT r FROM public.receipts WHERE id=w.receipt_id;
 IF NEW.user_id<>w.user_id OR c.user_id<>w.user_id OR c.currency IS DISTINCT FROM r.currency THEN RAISE EXCEPTION 'x1_payment_context_mismatch' USING ERRCODE='23514'; END IF;
 IF NEW.amount IS NULL OR NEW.amount::text IN ('NaN','Infinity','-Infinity') OR NEW.amount<=0 OR NEW.amount<>round(NEW.amount,2) OR coalesce(btrim(NEW.payment_ref),'')='' THEN RAISE EXCEPTION 'x1_invalid_payment' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.refund_payments p WHERE p.claim_id=NEW.claim_id AND p.payment_ref=NEW.payment_ref) THEN
   IF EXISTS(SELECT 1 FROM public.refund_payments p WHERE p.claim_id=NEW.claim_id AND p.payment_ref=NEW.payment_ref AND p.amount=NEW.amount AND p.user_id=NEW.user_id) THEN RETURN NULL; END IF;
   RAISE EXCEPTION 'x1_payment_reference_conflict' USING ERRCODE='23514';
 END IF;
 IF c.status NOT IN ('accepted','partially_received','pending','sent') THEN RAISE EXCEPTION 'x1_invalid_claim_state' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.refund_opportunities f WHERE f.watch_id=w.id AND f.status='refunded') THEN RAISE EXCEPTION 'x1_overlap_requires_reconciliation' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(p.amount),0) INTO used FROM public.refund_payments p WHERE p.claim_id=c.id;
 IF NEW.amount>cap OR used+NEW.amount>c.claimed_amount THEN RAISE EXCEPTION 'x1_payment_cap' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER ds_x1_guard_payment BEFORE INSERT OR UPDATE ON public.refund_payments FOR EACH ROW EXECUTE FUNCTION public.ds_x1_guard_payment();

CREATE FUNCTION public.ds_x1_declare_refund(p_id uuid,p_user uuid,p_amount numeric,p_correct boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE f public.refund_opportunities%ROWTYPE; cap numeric; stamp timestamptz:=clock_timestamp(); ev text; rid uuid;
BEGIN
 IF p_amount IS NULL OR p_amount::text IN ('NaN','Infinity','-Infinity') OR round(p_amount,2)<=0 OR p_correct IS NULL THEN RETURN jsonb_build_object('status','invalid_amount','max',NULL); END IF;
 SELECT receipt_id INTO rid FROM public.refund_opportunities WHERE id=p_id AND user_id=p_user;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found','max',NULL); END IF;
 -- Take the common lock before the fiche row lock. Never use a stale client snapshot.
 PERFORM 1 FROM public.receipts WHERE id=rid AND user_id=p_user FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found','max',NULL); END IF;
 SELECT * INTO f FROM public.refund_opportunities WHERE id=p_id AND user_id=p_user AND receipt_id=rid FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found','max',NULL); END IF;
 IF p_correct AND f.status<>'refunded' THEN RETURN jsonb_build_object('status','not_refunded','max',NULL); END IF;
 IF NOT p_correct AND f.status='refunded' THEN RETURN jsonb_build_object('status','already_refunded','max',NULL); END IF;
 IF p_correct AND f.received_amount=round(p_amount,2) THEN RETURN jsonb_build_object('status','unchanged','amount',f.received_amount,'max',NULL); END IF;
 cap:=public.ds_x1_receipt_remaining(rid,p_user,f.id,NULL);
 IF round(p_amount,2)>cap THEN RETURN jsonb_build_object('status','amount_too_high','max',cap); END IF;
 ev:=CASE WHEN p_correct THEN 'corrected' ELSE 'refunded' END;
 UPDATE public.refund_opportunities SET status='refunded',received_amount=round(p_amount,2),received_at=coalesce(f.received_at,stamp),updated_at=stamp,
 history=f.history WHERE id=f.id;
 RETURN jsonb_build_object('status',ev,'amount',round(p_amount,2),'max',NULL);
END $$;

-- Atomic payment and claim-state update; duplicate references never add money twice.
CREATE FUNCTION public.ds_x1_record_payment(p_claim uuid,p_reference text,p_amount numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.refund_claims%ROWTYPE; w public.price_watches%ROWTYPE; total numeric; next_status text; stamp timestamptz:=clock_timestamp(); inserted uuid;
BEGIN
 SELECT * INTO STRICT c FROM public.refund_claims WHERE id=p_claim;
 SELECT * INTO STRICT w FROM public.price_watches WHERE id=c.watch_id;
 PERFORM public.ds_x1_receipt_remaining(w.receipt_id,w.user_id,NULL,NULL);
 SELECT * INTO STRICT c FROM public.refund_claims WHERE id=p_claim FOR UPDATE;
 INSERT INTO public.refund_payments(claim_id,user_id,payment_ref,amount) VALUES(c.id,c.user_id,p_reference,p_amount) RETURNING id INTO inserted;
 SELECT coalesce(sum(amount),0) INTO total FROM public.refund_payments WHERE claim_id=c.id;
 next_status:=CASE WHEN total>=c.claimed_amount THEN 'fully_received' WHEN total>0 THEN 'partially_received' ELSE c.status END;
 IF next_status<>c.status THEN
   UPDATE public.refund_claims SET status=next_status,updated_at=stamp,history=coalesce(c.history,'[]'::jsonb)||jsonb_build_array(jsonb_build_object('to',next_status,'at',stamp)) WHERE id=c.id;
 END IF;
 IF inserted IS NOT NULL THEN
   INSERT INTO public.audit_log(actor_id,action,entity,entity_id,details) VALUES(c.user_id,'refund.payment_recorded','refund_claim',c.id,jsonb_build_object('payment_id',inserted,'amount',p_amount,'status',next_status));
 END IF;
 RETURN jsonb_build_object('status',next_status,'receivedCents',round(total*100),'changed',next_status<>c.status);
END $$;

REVOKE ALL ON FUNCTION public.ds_x1_receipt_remaining(uuid,uuid,uuid,uuid),public.ds_x1_guard_fiche(),public.ds_x1_audit_fiche(),public.ds_x1_guard_payment(),public.ds_x1_declare_refund(uuid,uuid,numeric,boolean),public.ds_x1_record_payment(uuid,text,numeric) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_x1_declare_refund(uuid,uuid,numeric,boolean),public.ds_x1_record_payment(uuid,text,numeric) TO service_role;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='sandbox_exec') THEN
 REVOKE ALL ON FUNCTION public.ds_x1_receipt_remaining(uuid,uuid,uuid,uuid),public.ds_x1_guard_fiche(),public.ds_x1_audit_fiche(),public.ds_x1_guard_payment(),public.ds_x1_declare_refund(uuid,uuid,numeric,boolean),public.ds_x1_record_payment(uuid,text,numeric) FROM sandbox_exec;
 END IF; END $$;
COMMIT;

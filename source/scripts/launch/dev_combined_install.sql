-- Candidate Remix DEV only. Execute as one transaction, never as individual statements.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DO $$ BEGIN
 IF to_regclass('public.pe33_budget') IS NOT NULL OR to_regclass('public.launch_publication_journal') IS NOT NULL THEN RAISE EXCEPTION 'Already installed or partial install: stop'; END IF;
 IF EXISTS(SELECT 1 FROM public.price_collection_tasks) THEN RAISE EXCEPTION 'Nonempty historical collection queue: review first'; END IF;
END $$;
-- SOURCE: sql_candidats/scripts/pe364/journal.sql
-- Isolated candidate. No production migration, no paid transport or publishing privileges.

CREATE TABLE public.pe364_dirty (
 watch_id uuid PRIMARY KEY, revision bigint NOT NULL CHECK(revision>0),
 dirty boolean NOT NULL DEFAULT true, due_at timestamptz NOT NULL DEFAULT now(),
 decision jsonb, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pe364_pending ON public.pe364_dirty(due_at,watch_id);
ALTER TABLE public.pe364_dirty ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pe364_dirty FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pe364_mark(p_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO public.pe364_dirty(watch_id,revision) SELECT p_id,1 WHERE p_id IS NOT NULL
 ON CONFLICT(watch_id) DO UPDATE SET revision=public.pe364_dirty.revision+1,dirty=true,due_at=pg_catalog.clock_timestamp(),decision=NULL,updated_at=pg_catalog.clock_timestamp();
$$;
CREATE FUNCTION public.pe364_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE old_id uuid; new_id uuid;
BEGIN
 IF TG_OP <> 'INSERT' THEN IF TG_TABLE_NAME='price_watches' THEN old_id:=OLD.id; ELSE old_id:=OLD.watch_id; END IF; END IF;
 IF TG_OP <> 'DELETE' THEN IF TG_TABLE_NAME='price_watches' THEN new_id:=NEW.id; ELSE new_id:=NEW.watch_id; END IF; END IF;
 PERFORM public.pe364_mark(old_id);
 IF new_id IS DISTINCT FROM old_id THEN PERFORM public.pe364_mark(new_id); END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER pe364_watch_change AFTER INSERT OR UPDATE OR DELETE ON public.price_watches FOR EACH ROW EXECUTE FUNCTION public.pe364_changed();
CREATE TRIGGER pe364_auth_change AFTER INSERT OR UPDATE OR DELETE ON public.monitoring_authorizations FOR EACH ROW EXECUTE FUNCTION public.pe364_changed();
-- Seed in the same transaction as trigger installation; existing watches are not missed.
INSERT INTO public.pe364_dirty(watch_id,revision) SELECT DISTINCT id,1 FROM public.price_watches WHERE id IS NOT NULL ON CONFLICT DO NOTHING;
CREATE FUNCTION public.pe364_batch(p_limit integer DEFAULT 100) RETURNS TABLE(watch_id uuid,revision text) LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT d.watch_id,d.revision::text FROM public.pe364_dirty d WHERE d.dirty OR d.due_at<=pg_catalog.statement_timestamp() ORDER BY d.due_at,d.watch_id LIMIT greatest(0,least(coalesce(p_limit,0),1000));
$$;
-- CAS: concurrent updates invalidate the advisory decision. No permission to dispatch granted.
CREATE FUNCTION public.pe364_save(p_id uuid,p_revision text,p_decision jsonb,p_due timestamptz) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_revision IS NULL OR p_revision !~ '^[1-9][0-9]{0,18}$' OR p_due IS NULL OR p_due<pg_catalog.statement_timestamp() OR p_due>pg_catalog.statement_timestamp()+interval '24 hours' OR p_decision IS NULL OR jsonb_typeof(p_decision)<>'object' OR p_decision->>'mode' IS DISTINCT FROM 'shadow' OR pg_column_size(p_decision)>4096 THEN RETURN false; END IF;
 UPDATE public.pe364_dirty SET dirty=false,decision=p_decision,due_at=p_due,updated_at=pg_catalog.clock_timestamp(),revision=revision+1
 WHERE watch_id=p_id AND revision::text=p_revision AND (dirty OR due_at<=pg_catalog.statement_timestamp());
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.pe364_mark(uuid),public.pe364_changed(),public.pe364_batch(integer),public.pe364_save(uuid,text,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pe364_batch(integer),public.pe364_save(uuid,text,jsonb,timestamptz) TO service_role;


-- SOURCE: sql_candidats/scripts/pe37/bridge.sql
-- Candidate for isolated restored DEV. Advisory only; not a production migration.

CREATE FUNCTION public.pe37_watch_facts(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('id',w.id,'context',w.price_context_id,'status',w.status,
 'revision',d.revision::text,'due_ms',floor(extract(epoch from d.due_at)*1000),
 'deadline_ms',floor(extract(epoch from ((w.watch_until+1)::timestamp AT TIME ZONE 'UTC'))*1000),
 'now_ms',floor(extract(epoch from statement_timestamp())*1000),
 'authorized', coalesce(w.status IN ('not_monitored','watching') AND EXISTS(
 SELECT 1 FROM public.monitoring_authorized_plan(w.user_id) p WHERE p.watch_id=w.id
 AND p.context_id=w.price_context_id AND p.deadline=w.watch_until),false))
 FROM public.price_watches w JOIN public.pe364_dirty d ON d.watch_id=w.id WHERE w.id=p_id;
$$;
REVOKE ALL ON FUNCTION public.pe37_watch_facts(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pe37_watch_facts(uuid) TO service_role;
-- The exported role grants differ from the old laboratory fixture. Explicitly restrict new objects.


-- SOURCE: sql_candidats/scripts/pe371/wallet.sql
-- Candidate migration: actual DEV tables; no provider calls, no historical rewrites.

CREATE TABLE public.pe371_refund_reconciliation (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 watch_id uuid NOT NULL,
 fingerprint jsonb NOT NULL,
 overlap_cents bigint NOT NULL CHECK (overlap_cents>=0),
 evidence_ref text NOT NULL CHECK (length(trim(evidence_ref)) BETWEEN 1 AND 200),
 recorded_by text NOT NULL DEFAULT current_user,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX pe371_reconciliation_watch ON public.pe371_refund_reconciliation(watch_id,id DESC);
ALTER TABLE public.pe371_refund_reconciliation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pe371_refund_reconciliation FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.pe371_refund_reconciliation_id_seq FROM PUBLIC,anon,authenticated,service_role;
-- Single statement snapshot. Only rows belonging to the watch owner may contribute.
CREATE FUNCTION public.pe371_refund_rows(p_user uuid,p_watch uuid DEFAULT NULL)
RETURNS TABLE(watch_id uuid,claim_status text,claimed_cents bigint,paid_cents bigint,fiche_status text,declared_cents bigint,potential_cents bigint,fingerprint jsonb,needs_review boolean,overlap_cents bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH src AS (
 SELECT w.id AS wid,c.status AS cs,coalesce(round(c.claimed_amount*100)::bigint,0) AS cc,
 coalesce(p.total,0)::bigint AS pc,f.status AS fs,
 CASE WHEN f.status='refunded' THEN coalesce(round(f.received_amount*100)::bigint,0) ELSE 0 END AS dc,
 coalesce(round(f.potential_amount*100)::bigint,0) AS pot,
 jsonb_build_object('claim',c.id,'claim_status',c.status,'claimed',c.claimed_amount,'claim_currency',c.currency,'payments',coalesce(p.details,'[]'::jsonb),'fiche',f.id,'fiche_status',f.status,'declared',f.received_amount,'received_at',f.received_at,'updated_at',f.updated_at,'fiche_currency',f.currency) AS fp,
 (coalesce(p.bad,false) OR (coalesce(p.total,0)>0 AND (c.status NOT IN ('accepted','partially_received','fully_received','pending','sent') OR p.total>round(c.claimed_amount*100))) OR (f.status='refunded' AND (coalesce(f.received_amount,0)<=0 OR f.received_amount<>round(f.received_amount,2))) OR (c.id IS NOT NULL AND f.id IS NOT NULL AND c.currency<>f.currency)) AS invalid
 FROM public.price_watches w
 LEFT JOIN public.refund_claims c ON c.watch_id=w.id AND c.user_id=w.user_id
 LEFT JOIN public.refund_opportunities f ON f.watch_id=w.id AND f.user_id=w.user_id
 LEFT JOIN LATERAL (SELECT sum(round(r.amount*100)::bigint) AS total,
 jsonb_agg(jsonb_build_array(r.id,r.payment_ref,r.amount,r.confirmed_at,r.user_id) ORDER BY r.id) AS details,
 bool_or(r.user_id<>w.user_id OR r.amount<>round(r.amount,2)) AS bad FROM public.refund_payments r WHERE r.claim_id=c.id) p ON true
 WHERE (p_user IS NULL OR w.user_id=p_user) AND (p_watch IS NULL OR w.id=p_watch) AND (c.id IS NOT NULL OR f.id IS NOT NULL)
 ), matched AS (SELECT s.*,r.overlap_cents AS ov FROM src s LEFT JOIN LATERAL (SELECT x.overlap_cents,x.fingerprint FROM public.pe371_refund_reconciliation x WHERE x.watch_id=s.wid ORDER BY x.id DESC LIMIT 1) r ON r.fingerprint=s.fp)
 SELECT wid,cs,cc,pc,fs,dc,pot,fp,
 coalesce(invalid,false) OR (pc>0 AND dc>0 AND (ov IS NULL OR ov>least(pc,dc))),
 CASE WHEN pc>0 AND dc>0 THEN coalesce(ov,0) ELSE 0 END FROM matched;
$$;
REVOKE ALL ON FUNCTION public.pe371_refund_rows(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Evidence must be reviewed outside the application. No client or service-role write grant.
CREATE FUNCTION public.pe371_reconcile(p_watch uuid,p_expected jsonb,p_overlap_cents bigint,p_evidence_ref text) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE r record;
BEGIN
 SELECT * INTO STRICT r FROM public.pe371_refund_rows(NULL,p_watch);
 IF r.fingerprint IS DISTINCT FROM p_expected OR r.paid_cents<=0 OR r.declared_cents<=0 OR p_overlap_cents IS NULL OR p_overlap_cents<0 OR p_overlap_cents>least(r.paid_cents,r.declared_cents) THEN RAISE EXCEPTION 'invalid or stale reconciliation'; END IF;
 INSERT INTO public.pe371_refund_reconciliation(watch_id,fingerprint,overlap_cents,evidence_ref) VALUES(p_watch,p_expected,p_overlap_cents,p_evidence_ref);
END; $$;
REVOKE ALL ON FUNCTION public.pe371_reconcile(uuid,jsonb,bigint,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pe371_wallet(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH rows AS (SELECT *,paid_cents+declared_cents-overlap_cents AS received FROM public.pe371_refund_rows(p_user,NULL) WHERE p_user IS NOT NULL), totals AS (
 SELECT coalesce(sum(received) FILTER (WHERE NOT needs_review),0) AS received,
 coalesce(sum(potential_cents) FILTER(WHERE NOT needs_review AND claim_status IS NULL AND fiche_status='to_confirm_in_store'),0) AS confirm,
 coalesce(sum(greatest(0,claimed_cents-received)) FILTER(WHERE NOT needs_review AND claim_status='eligible'),0) AS eligible,
 coalesce(sum(greatest(0,claimed_cents-received)) FILTER(WHERE NOT needs_review AND claim_status IN ('prepared','sent','pending','accepted','partially_received')),0) AS progress,
 count(*) FILTER(WHERE needs_review) AS pending FROM rows)
 SELECT jsonb_build_object('receivedCents',received,'toConfirmCents',confirm,'eligibleCents',eligible,'claimInProgressCents',progress,'potentialCents',confirm+eligible+progress,'withdrawableCents',0,'reconciliationPendingCount',pending) FROM totals;
$$;
CREATE FUNCTION public.pe371_prior_refunds(p_watch uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN p_watch IS NULL OR NOT EXISTS(SELECT 1 FROM public.price_watches WHERE id=p_watch) THEN NULL WHEN coalesce(bool_or(needs_review),false) THEN NULL ELSE coalesce(sum(paid_cents+declared_cents-overlap_cents),0)/100.0 END FROM public.pe371_refund_rows(NULL,p_watch);
$$;
REVOKE ALL ON FUNCTION public.pe371_wallet(uuid),public.pe371_prior_refunds(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pe371_wallet(uuid),public.pe371_prior_refunds(uuid) TO service_role;


-- SOURCE: sql_candidats/scripts/pe23/sql/01_authorization_candidate.sql
-- LOCAL CANDIDATE: trusted planner must supply exact validated context bindings.
CREATE TABLE public.pe22_task_watch_bindings (
 task_id uuid NOT NULL REFERENCES public.price_collection_tasks(id) ON DELETE CASCADE,
 user_id uuid NOT NULL, watch_id uuid NOT NULL, context_id uuid NOT NULL,
 PRIMARY KEY(task_id,watch_id)
);
ALTER TABLE public.pe22_task_watch_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pe22_task_watch_bindings FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,DELETE ON public.pe22_task_watch_bindings TO service_role;
CREATE FUNCTION public.pe22_task_authorized(p_task uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid;
BEGIN
 -- Same advisory-lock namespace as authorize/revoke_monitoring_pilot.
 FOR u IN SELECT DISTINCT b.user_id FROM public.pe22_task_watch_bindings b WHERE b.task_id=p_task ORDER BY b.user_id LOOP
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(u::text,2711));
 END LOOP;
 RETURN EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings b
 CROSS JOIN LATERAL public.monitoring_authorized_plan(b.user_id) p
 WHERE b.task_id=p_task AND p.watch_id=b.watch_id AND p.context_id=b.context_id
 AND p.deadline >= (pg_catalog.statement_timestamp() AT TIME ZONE 'UTC')::date);
END $$;
REVOKE ALL ON FUNCTION public.pe22_task_authorized(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe22_task_authorized(uuid) TO service_role;

-- SOURCE: sql_candidats/scripts/pe23/sql/02_claim_candidate.sql
-- LOCAL CANDIDATE ONLY. Do not deploy before checking provider keys, grants, and settlement.
CREATE OR REPLACE FUNCTION public.claim_price_collection_tasks(p_worker text, p_provider text, p_budget_key text, p_cycle date, p_limit integer DEFAULT 1, p_lease_seconds integer DEFAULT 150)
 RETURNS SETOF public.price_collection_tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE ctl public.engine_controls%ROWTYPE; conc integer; running integer; reserved numeric; balance numeric; t public.price_collection_tasks%ROWTYPE; n integer := 0; checked_at timestamptz;
BEGIN
  -- Fail closed for the two existing provider profiles; review mapping before deployment.
  IF p_provider IS NULL OR p_budget_key IS NULL OR NOT ((p_provider = 'scavio_walmart_ca' AND p_budget_key = 'scavio_budget') OR (p_provider = 'bluecart_walmart_ca' AND p_budget_key = 'bluecart_budget')) THEN RETURN; END IF;
  SELECT * INTO ctl FROM public.engine_controls WHERE engine_key = p_budget_key FOR UPDATE;
  IF NOT FOUND OR ctl.status IS DISTINCT FROM 'active' THEN RETURN; END IF;
  BEGIN
    checked_at := (ctl.details->'balance'->>'checked_at')::timestamptz;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RETURN; END;
  IF checked_at IS NULL OR checked_at < now() - interval '30 minutes' OR checked_at > now() THEN RETURN; END IF;
  BEGIN
    conc := COALESCE(NULLIF(ctl.details->>'concurrency','')::integer, 1);
    balance := NULLIF(ctl.details->'balance'->>'credits','')::numeric;
  EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN; END;
  IF conc < 1 OR balance IS NULL OR balance::text IN ('NaN','Infinity','-Infinity') OR balance < 0 THEN RETURN; END IF;
  IF p_worker IS NULL OR btrim(p_worker) = '' OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 900 THEN RETURN; END IF;
  -- Verrou expiré : l'appel fournisseur a pu partir et être facturé sans que sa réponse soit enregistrée. Résultat incertain :
  -- la tâche n'est jamais relancée à l'aveugle dans ce cycle ; le cycle suivant en crée une nouvelle.
  UPDATE public.price_collection_tasks
     SET status = 'uncertain', outcome = 'result_unknown', last_error = 'lease_expired', lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE provider = p_provider AND status = 'running' AND lease_expires_at < now();
  SELECT count(*) FILTER (WHERE status='running'), COALESCE(sum(CASE WHEN status='done' THEN greatest(cost,coalesce(credits_spent,cost)) ELSE cost END),0) INTO running,reserved
  FROM public.price_collection_tasks WHERE provider=p_provider AND (status IN ('running','uncertain') OR (status='done' AND updated_at >= checked_at));
  FOR t IN SELECT * FROM public.price_collection_tasks
            WHERE provider = p_provider AND budget_key = p_budget_key AND cycle = p_cycle AND status IN ('queued','retry','blocked_budget') AND run_after <= now()
            ORDER BY created_at, id FOR UPDATE SKIP LOCKED LOOP
    EXIT WHEN n >= GREATEST(1, p_limit) OR running >= conc;
    IF t.cost IS NULL OR t.cost::text IN ('NaN','Infinity','-Infinity') OR t.cost <= 0 OR t.attempts >= t.max_attempts THEN CONTINUE; END IF;
    IF NOT public.pe22_task_authorized(t.id) THEN CONTINUE; END IF;
    IF balance IS NULL OR reserved + t.cost > balance THEN
      UPDATE public.price_collection_tasks SET status = 'blocked_budget', outcome = 'insufficient_credits', updated_at = now() WHERE id = t.id AND status <> 'blocked_budget';
      CONTINUE;
    END IF;
    UPDATE public.price_collection_tasks
       SET status = 'running', attempts = attempts + 1, lease_owner = p_worker, lease_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now()
     WHERE id = t.id RETURNING * INTO t;
    running := running + 1; reserved := reserved + t.cost; n := n + 1;
    RETURN NEXT t;
  END LOOP;
END $function$
;


REVOKE ALL ON FUNCTION public.claim_price_collection_tasks(text,text,text,date,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_price_collection_tasks(text,text,text,date,integer,integer) TO service_role;

-- SOURCE: sql_candidats/scripts/pe23/sql/04_dispatch_settlement.sql
-- Candidate only: dispatch authorization is linearized at this transaction, not at network delivery.
CREATE TABLE public.pe22_dispatches(task_id uuid NOT NULL REFERENCES public.price_collection_tasks(id), attempt integer NOT NULL, worker text NOT NULL, state text NOT NULL CHECK(state IN ('dispatched','settled','uncertain')), reserved numeric NOT NULL CHECK(reserved>0), charged numeric, PRIMARY KEY(task_id,attempt));
ALTER TABLE public.pe22_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pe22_dispatches FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pe22_dispatch(p_task uuid,p_worker text,p_attempt integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.price_collection_tasks%ROWTYPE; ctl public.engine_controls%ROWTYPE; checked timestamptz;
BEGIN
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO ctl FROM public.engine_controls WHERE engine_key=t.budget_key FOR UPDATE;
 IF NOT FOUND OR ctl.status<>'active' THEN RETURN false; END IF;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task FOR UPDATE;
 IF t.status<>'running' OR t.lease_owner IS DISTINCT FROM p_worker OR t.attempts IS DISTINCT FROM p_attempt OR t.lease_expires_at IS NULL OR t.lease_expires_at<=clock_timestamp() THEN RETURN false; END IF;
 BEGIN checked := (ctl.details->'balance'->>'checked_at')::timestamptz; EXCEPTION WHEN OTHERS THEN RETURN false; END;
 IF checked IS NULL OR checked < clock_timestamp()-interval '30 minutes' OR checked>clock_timestamp() THEN RETURN false; END IF;
 IF NOT public.pe22_task_authorized(p_task) THEN RETURN false; END IF;
 INSERT INTO public.pe22_dispatches(task_id,attempt,worker,state,reserved) VALUES(p_task,p_attempt,p_worker,'dispatched',t.cost) ON CONFLICT DO NOTHING;
 RETURN FOUND;
END $$;
CREATE FUNCTION public.pe22_settle(p_task uuid,p_worker text,p_attempt integer,p_charged numeric,p_known boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.price_collection_tasks%ROWTYPE; d public.pe22_dispatches%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.engine_controls WHERE engine_key=t.budget_key FOR UPDATE;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task FOR UPDATE;
 SELECT * INTO d FROM public.pe22_dispatches WHERE task_id=p_task AND attempt=p_attempt FOR UPDATE;
 IF NOT FOUND OR d.worker IS DISTINCT FROM p_worker OR d.state<>'dispatched' OR t.attempts IS DISTINCT FROM p_attempt OR t.status NOT IN ('running','uncertain') THEN RETURN false; END IF;
 IF p_known IS DISTINCT FROM true OR p_charged IS NULL OR p_charged::text IN ('NaN','Infinity','-Infinity') OR p_charged<0 THEN
 UPDATE public.pe22_dispatches SET state='uncertain' WHERE task_id=p_task AND attempt=p_attempt;
 UPDATE public.price_collection_tasks SET status='uncertain',outcome='billing_unknown',lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=p_task;
 ELSE
 UPDATE public.pe22_dispatches SET state='settled',charged=p_charged WHERE task_id=p_task AND attempt=p_attempt;
 UPDATE public.price_collection_tasks SET status='done',outcome='billing_settled',credits_spent=p_charged,lease_owner=NULL,lease_expires_at=NULL,completed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=p_task;
 IF p_charged>d.reserved THEN UPDATE public.engine_controls SET status='paused',pause_reason='charge_exceeds_reservation' WHERE engine_key=t.budget_key; END IF;
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.pe22_dispatch(uuid,text,integer), public.pe22_settle(uuid,text,integer,numeric,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe22_dispatch(uuid,text,integer), public.pe22_settle(uuid,text,integer,numeric,boolean) TO service_role;

-- SOURCE: sql_candidats/scripts/pe23/sql/06_dispatch_guard.sql
-- Candidate: prevent dispatch after a balance downgrade or a prior unresolved attempt.
ALTER FUNCTION public.pe22_dispatch(uuid,text,integer) RENAME TO pe22_dispatch_v3;
REVOKE ALL ON FUNCTION public.pe22_dispatch_v3(uuid,text,integer) FROM service_role;
CREATE FUNCTION public.pe22_dispatch(p_task uuid,p_worker text,p_attempt integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.price_collection_tasks%ROWTYPE; ctl public.engine_controls%ROWTYPE; checked timestamptz; balance numeric; reserved numeric;
BEGIN
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 IF NOT ((t.provider='scavio_walmart_ca' AND t.budget_key='scavio_budget') OR (t.provider='bluecart_walmart_ca' AND t.budget_key='bluecart_budget')) THEN RETURN false; END IF;
 SELECT * INTO ctl FROM public.engine_controls WHERE engine_key=t.budget_key FOR UPDATE;
 IF NOT FOUND OR ctl.status IS DISTINCT FROM 'active' THEN RETURN false; END IF;
 BEGIN
 checked := (ctl.details->'balance'->>'checked_at')::timestamptz;
 balance := (ctl.details->'balance'->>'credits')::numeric;
 EXCEPTION WHEN OTHERS THEN RETURN false; END;
 IF checked IS NULL OR checked < clock_timestamp()-interval '30 minutes' OR checked>clock_timestamp() OR balance IS NULL OR balance::text IN ('NaN','Infinity','-Infinity') OR balance<0 THEN RETURN false; END IF;
 SELECT coalesce(sum(CASE WHEN status='done' THEN greatest(cost,coalesce(credits_spent,cost)) ELSE cost END),0) INTO reserved FROM public.price_collection_tasks WHERE provider=t.provider AND (status IN ('running','uncertain') OR (status='done' AND updated_at>=checked));
 IF reserved>balance THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.pe22_dispatches WHERE task_id=p_task AND state IN ('dispatched','uncertain')) THEN RETURN false; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(t.collection_key,2723));
 IF EXISTS(SELECT 1 FROM public.pe22_dispatches d JOIN public.price_collection_tasks x ON x.id=d.task_id WHERE x.collection_key=t.collection_key AND d.state IN ('dispatched','uncertain')) THEN RETURN false; END IF;
 RETURN public.pe22_dispatch_v3(p_task,p_worker,p_attempt);
END $$;
REVOKE ALL ON FUNCTION public.pe22_dispatch(uuid,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe22_dispatch(uuid,text,integer) TO service_role;

-- SOURCE: sql_candidats/scripts/pe23/sql/08_native_plan.sql
-- PE-23 candidate: exact online Walmart context only. Never infer a store-shelf price.
-- Applied after 01,02,04,06; no calls outside PostgreSQL.
CREATE FUNCTION public.pe23_plan(p_cycle date, p_dry_run boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r record; v_task_id uuid; n integer:=0; links integer:=0; added integer;
BEGIN
 IF p_cycle IS NULL OR p_cycle NOT BETWEEN (now() AT TIME ZONE 'UTC')::date-1 AND (now() AT TIME ZONE 'UTC')::date THEN RAISE EXCEPTION 'invalid cycle'; END IF;
 FOR r IN
 WITH eligible AS (
 SELECT a.user_id,p.watch_id,p.context_id, c.zone_key,c.currency,c.channel,c.seller,c.variant_key, m.official_domain,pr.gtin
 FROM (SELECT DISTINCT user_id FROM public.monitoring_authorizations WHERE revoked_at IS NULL) a
 CROSS JOIN LATERAL public.monitoring_authorized_plan(a.user_id) p
 JOIN public.price_watches w ON w.id=p.watch_id AND w.user_id=a.user_id AND w.price_context_id=p.context_id
 JOIN public.price_contexts c ON c.id=p.context_id
 JOIN public.merchants m ON m.id=c.merchant_id
 JOIN public.products pr ON pr.id=c.product_id
 WHERE p.deadline >= (now() AT TIME ZONE 'UTC')::date AND w.status='watching' AND w.identity_confirmed
 AND c.is_complete AND c.country='CA' AND c.currency='CAD' AND c.channel='online' AND c.seller='merchant' AND c.variant_key=''
 AND m.official_domain='walmart.ca' AND c.zone_key ~ '^store:[0-9]+$' AND pr.gtin ~ '^[0-9]{8,14}$'
 ), grouped AS (SELECT context_id,zone_key,official_domain,gtin, jsonb_agg(jsonb_build_object('user_id',user_id,'watch_id',watch_id)) AS watches FROM eligible GROUP BY context_id,zone_key,official_domain,gtin)
 SELECT g.*, k.provider,k.budget_key,k.cost,k.item_id FROM grouped g
 CROSS JOIN LATERAL (
 SELECT v.provider,v.budget_key,v.cost,l.payload->>'item_id' AS item_id
 FROM (VALUES ('bluecart_walmart_ca','bluecart_budget',1),('scavio_walmart_ca','scavio_budget',2)) v(provider,budget_key,cost)
 JOIN public.product_source_lookups l ON l.source=v.provider AND l.gtin='match:'||g.gtin AND l.found
 JOIN public.engine_controls e ON e.engine_key=v.budget_key AND e.status='active'
 WHERE l.payload->>'status'='confirmed' AND l.payload->>'upc' ~ '^[0-9]{8,14}$'
 AND ltrim(l.payload->>'upc','0')=ltrim(g.gtin,'0') AND nullif(l.payload->>'item_id','') IS NOT NULL
 AND l.fetched_at >= now()-interval '24 hours'
 AND (v.provider<>'scavio_walmart_ca' OR nullif(e.details->'postal_codes'->>substring(g.zone_key from 7),'') IS NOT NULL)
 -- No guessed SKU, no use of a match from another provider.
 ORDER BY v.cost,v.provider,l.fetched_at DESC LIMIT 1) k
 ORDER BY g.context_id
 LOOP
 n:=n+1;
 IF p_dry_run IS DISTINCT FROM false THEN CONTINUE; END IF;
 INSERT INTO public.price_collection_tasks(cycle,collection_key,provider,budget_key,merchant,gtin,store,scope,item_id,indicative,watch_count,cost,max_attempts)
 VALUES(p_cycle,'pe23:'||r.context_id,r.provider,r.budget_key,r.official_domain,r.gtin,substring(r.zone_key from 7),'local',r.item_id,true,jsonb_array_length(r.watches),r.cost,1)
 ON CONFLICT(cycle,collection_key) DO NOTHING;
 SELECT t.id INTO v_task_id FROM public.price_collection_tasks t WHERE t.cycle=p_cycle AND t.collection_key='pe23:'||r.context_id AND t.status IN ('queued','blocked_budget') AND t.attempts=0 AND t.provider=r.provider AND t.item_id=r.item_id FOR UPDATE;
 IF NOT FOUND THEN CONTINUE; END IF;
 INSERT INTO public.pe22_task_watch_bindings(task_id,user_id,watch_id,context_id)
 SELECT v_task_id,x.user_id,x.watch_id,r.context_id FROM jsonb_to_recordset(r.watches) x(user_id uuid,watch_id uuid) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS added=ROW_COUNT; links:=links+added;
 UPDATE public.price_collection_tasks t SET watch_count=(SELECT count(*) FROM public.pe22_task_watch_bindings b WHERE b.task_id=t.id) WHERE t.id=v_task_id;
 END LOOP;
 RETURN jsonb_build_object('status',CASE WHEN p_dry_run IS DISTINCT FROM false THEN 'dry_run' ELSE 'planned' END,'contexts',n,'new_links',links,'pending',CASE WHEN p_dry_run IS DISTINCT FROM false THEN 0 ELSE (SELECT count(*) FROM public.price_collection_tasks WHERE cycle=p_cycle AND collection_key LIKE 'pe23:%' AND status IN ('queued','blocked_budget') AND run_after<=now()) END);
END $$;
-- Revalidate the exact context at claim and dispatch, not just an authorization for any context.
CREATE OR REPLACE FUNCTION public.pe22_task_authorized(p_task uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid;
BEGIN
 FOR u IN SELECT DISTINCT b.user_id FROM public.pe22_task_watch_bindings b WHERE b.task_id=p_task ORDER BY b.user_id LOOP
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(u::text,2711)); END LOOP;
 RETURN EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings b
 JOIN public.price_collection_tasks t ON t.id=b.task_id
 CROSS JOIN LATERAL public.monitoring_authorized_plan(b.user_id) p
 JOIN public.price_watches w ON w.id=p.watch_id AND w.user_id=b.user_id AND w.price_context_id=p.context_id
 JOIN public.price_contexts c ON c.id=p.context_id
 JOIN public.merchants m ON m.id=c.merchant_id JOIN public.products pr ON pr.id=c.product_id
 JOIN public.product_source_lookups l ON l.source=t.provider AND l.gtin='match:'||pr.gtin AND l.found
 WHERE b.task_id=p_task AND p.watch_id=b.watch_id AND p.context_id=b.context_id AND p.deadline >= (now() AT TIME ZONE 'UTC')::date
 AND t.collection_key='pe23:'||c.id AND t.merchant=m.official_domain AND m.official_domain='walmart.ca' AND t.gtin=pr.gtin
 AND c.zone_key='store:'||t.store AND c.channel='online' AND c.currency='CAD' AND c.country='CA' AND c.seller='merchant' AND c.variant_key='' AND c.is_complete
 AND t.indicative AND t.scope='local' AND w.status='watching' AND w.identity_confirmed
 AND l.payload->>'status'='confirmed' AND l.payload->>'item_id'=t.item_id AND l.payload->>'upc' ~ '^[0-9]{8,14}$' AND ltrim(l.payload->>'upc','0')=ltrim(pr.gtin,'0') AND l.fetched_at>=now()-interval '24 hours'
 AND ((t.provider='bluecart_walmart_ca' AND t.budget_key='bluecart_budget' AND t.cost=1) OR (t.provider='scavio_walmart_ca' AND t.budget_key='scavio_budget' AND t.cost=2)));
END $$;
REVOKE ALL ON FUNCTION public.pe23_plan(date,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe23_plan(date,boolean) TO service_role;
-- No direct modification by server of the new bindings; planner owns them.
REVOKE INSERT,DELETE,UPDATE ON public.pe22_task_watch_bindings FROM service_role;
-- Aggregate accounting, not personal identifiers or raw provider responses.
CREATE FUNCTION public.pe23_cost_summary() RETURNS TABLE(provider text, state text, attempts bigint, reserved numeric, charged numeric)
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT t.provider,d.state,count(*),sum(d.reserved),sum(d.charged) FROM public.pe22_dispatches d JOIN public.price_collection_tasks t ON t.id=d.task_id GROUP BY t.provider,d.state
$$;
REVOKE ALL ON FUNCTION public.pe23_cost_summary() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe23_cost_summary() TO service_role;
-- Reservation refused before any dispatch: safe release, no retry in the same cycle.
CREATE FUNCTION public.pe23_cancel_unsent(p_task uuid,p_worker text,p_attempt integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.price_collection_tasks%ROWTYPE;
BEGIN
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.engine_controls WHERE engine_key=t.budget_key FOR UPDATE;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task FOR UPDATE;
 IF t.status<>'running' OR t.lease_owner IS DISTINCT FROM p_worker OR t.attempts IS DISTINCT FROM p_attempt OR EXISTS(SELECT 1 FROM public.pe22_dispatches WHERE task_id=p_task) THEN RETURN false; END IF;
 UPDATE public.price_collection_tasks SET status='failed', outcome='dispatch_refused', lease_owner=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=p_task;
 RETURN true;
END $$;
-- Read a balance only outside all in-flight/unresolved requests; compare timestamp again under the provider lock.
CREATE FUNCTION public.pe23_balance_snapshot(p_provider text,p_started timestamptz,p_credits numeric) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE k text; e public.engine_controls%ROWTYPE; previous timestamptz;
BEGIN
 k:=CASE p_provider WHEN 'bluecart_walmart_ca' THEN 'bluecart_budget' WHEN 'scavio_walmart_ca' THEN 'scavio_budget' ELSE NULL END;
 IF k IS NULL OR p_started IS NULL OR p_started>clock_timestamp() OR p_started<clock_timestamp()-interval '1 minute' OR p_credits IS NULL OR p_credits::text IN ('NaN','Infinity','-Infinity') OR p_credits<0 THEN RETURN false; END IF;
 SELECT * INTO e FROM public.engine_controls WHERE engine_key=k FOR UPDATE;
 IF NOT FOUND OR e.status<>'active' THEN RETURN false; END IF;
 BEGIN previous:=(e.details->'balance'->>'checked_at')::timestamptz; EXCEPTION WHEN OTHERS THEN RETURN false; END;
 IF previous>=p_started OR EXISTS(SELECT 1 FROM public.price_collection_tasks WHERE provider=p_provider AND (status IN ('running','uncertain') OR (status='done' AND updated_at>=p_started))) THEN RETURN false; END IF;
 UPDATE public.engine_controls SET details=jsonb_set(details,'{balance}',jsonb_build_object('credits',p_credits,'checked_at',p_started),true),updated_at=clock_timestamp() WHERE engine_key=k;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.pe23_cancel_unsent(uuid,text,integer),public.pe23_balance_snapshot(text,timestamptz,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe23_cancel_unsent(uuid,text,integer),public.pe23_balance_snapshot(text,timestamptz,numeric) TO service_role;

-- SOURCE: sql_candidats/scripts/pe361/planner.sql
-- PE-36.1 candidate: preserve existing exact authorization and provider rules.
-- Install after 08_native_plan.sql. No provider calls. Historical migration unchanged.
CREATE OR REPLACE FUNCTION public.pe23_plan(p_cycle date, p_dry_run boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer:=0; links integer:=0;
BEGIN
 IF p_cycle IS NULL OR p_cycle NOT BETWEEN (now() AT TIME ZONE 'UTC')::date-1 AND (now() AT TIME ZONE 'UTC')::date THEN RAISE EXCEPTION 'invalid cycle'; END IF;
 IF p_dry_run IS DISTINCT FROM false THEN
 SELECT count(*) INTO n FROM (
 WITH grouped_watches AS MATERIALIZED (SELECT x.context_id,count(*) AS watch_count FROM (
 WITH authorized AS MATERIALIZED (
 SELECT a.user_id,p.watch_id,p.context_id,p.deadline
 FROM (SELECT DISTINCT user_id FROM public.monitoring_authorizations WHERE revoked_at IS NULL) a
 CROSS JOIN LATERAL public.monitoring_authorized_plan(a.user_id) p
 )
 SELECT p.user_id,p.watch_id,p.context_id
 FROM authorized p
 JOIN public.price_watches w ON w.id=p.watch_id AND w.user_id=p.user_id AND w.price_context_id=p.context_id
 WHERE p.deadline >= (now() AT TIME ZONE 'UTC')::date AND w.status='watching' AND w.identity_confirmed
 ) x GROUP BY x.context_id), grouped AS MATERIALIZED (
 SELECT g.context_id,g.watch_count,c.zone_key,m.official_domain,pr.gtin
 FROM grouped_watches g
 JOIN public.price_contexts c ON c.id=g.context_id
 JOIN public.merchants m ON m.id=c.merchant_id
 JOIN public.products pr ON pr.id=c.product_id
 WHERE c.is_complete AND c.country='CA' AND c.currency='CAD' AND c.channel='online' AND c.seller='merchant' AND c.variant_key=''
 AND m.official_domain='walmart.ca' AND c.zone_key ~ '^store:[0-9]+$' AND pr.gtin ~ '^[0-9]{8,14}$'
 )
 SELECT g.*, k.provider,k.budget_key,k.cost,k.item_id FROM grouped g
 CROSS JOIN LATERAL (
 SELECT v.provider,v.budget_key,v.cost,l.payload->>'item_id' AS item_id
 FROM (VALUES ('bluecart_walmart_ca','bluecart_budget',1),('scavio_walmart_ca','scavio_budget',2)) v(provider,budget_key,cost)
 JOIN public.product_source_lookups l ON l.source=v.provider AND l.gtin='match:'||g.gtin AND l.found
 JOIN public.engine_controls e ON e.engine_key=v.budget_key AND e.status='active'
 WHERE l.payload->>'status'='confirmed' AND l.payload->>'upc' ~ '^[0-9]{8,14}$'
 AND ltrim(l.payload->>'upc','0')=ltrim(g.gtin,'0') AND nullif(l.payload->>'item_id','') IS NOT NULL
 AND l.fetched_at >= now()-interval '24 hours'
 AND (v.provider<>'scavio_walmart_ca' OR nullif(e.details->'postal_codes'->>substring(g.zone_key from 7),'') IS NOT NULL)
 -- No guessed SKU, no use of a match from another provider.
 ORDER BY v.cost,v.provider,l.fetched_at DESC LIMIT 1) k
 ) q;
 RETURN jsonb_build_object('status','dry_run','contexts',n,'new_links',0,'pending',0);
 END IF;
 -- No IF NOT EXISTS: a caller-controlled name collision fails closed. All references explicitly qualified.
 CREATE TEMP TABLE pe361_watches ON COMMIT DROP AS
 WITH authorized AS MATERIALIZED (
 SELECT a.user_id,p.watch_id,p.context_id,p.deadline
 FROM (SELECT DISTINCT user_id FROM public.monitoring_authorizations WHERE revoked_at IS NULL) a
 CROSS JOIN LATERAL public.monitoring_authorized_plan(a.user_id) p
 )
 SELECT p.user_id,p.watch_id,p.context_id
 FROM authorized p
 JOIN public.price_watches w ON w.id=p.watch_id AND w.user_id=p.user_id AND w.price_context_id=p.context_id
 WHERE p.deadline >= (now() AT TIME ZONE 'UTC')::date AND w.status='watching' AND w.identity_confirmed;
 ANALYZE pg_temp.pe361_watches;
 CREATE TEMP TABLE pe361_stage ON COMMIT DROP AS
 WITH grouped_watches AS MATERIALIZED (SELECT context_id,count(*) AS watch_count FROM pg_temp.pe361_watches GROUP BY context_id), grouped AS MATERIALIZED (
 SELECT g.context_id,g.watch_count,c.zone_key,m.official_domain,pr.gtin
 FROM grouped_watches g
 JOIN public.price_contexts c ON c.id=g.context_id
 JOIN public.merchants m ON m.id=c.merchant_id
 JOIN public.products pr ON pr.id=c.product_id
 WHERE c.is_complete AND c.country='CA' AND c.currency='CAD' AND c.channel='online' AND c.seller='merchant' AND c.variant_key=''
 AND m.official_domain='walmart.ca' AND c.zone_key ~ '^store:[0-9]+$' AND pr.gtin ~ '^[0-9]{8,14}$'
 )
 SELECT g.*, k.provider,k.budget_key,k.cost,k.item_id FROM grouped g
 CROSS JOIN LATERAL (
 SELECT v.provider,v.budget_key,v.cost,l.payload->>'item_id' AS item_id
 FROM (VALUES ('bluecart_walmart_ca','bluecart_budget',1),('scavio_walmart_ca','scavio_budget',2)) v(provider,budget_key,cost)
 JOIN public.product_source_lookups l ON l.source=v.provider AND l.gtin='match:'||g.gtin AND l.found
 JOIN public.engine_controls e ON e.engine_key=v.budget_key AND e.status='active'
 WHERE l.payload->>'status'='confirmed' AND l.payload->>'upc' ~ '^[0-9]{8,14}$'
 AND ltrim(l.payload->>'upc','0')=ltrim(g.gtin,'0') AND nullif(l.payload->>'item_id','') IS NOT NULL
 AND l.fetched_at >= now()-interval '24 hours'
 AND (v.provider<>'scavio_walmart_ca' OR nullif(e.details->'postal_codes'->>substring(g.zone_key from 7),'') IS NOT NULL)
 -- No guessed SKU, no use of a match from another provider.
 ORDER BY v.cost,v.provider,l.fetched_at DESC LIMIT 1) k;
 GET DIAGNOSTICS n=ROW_COUNT;
 ALTER TABLE pg_temp.pe361_stage ADD PRIMARY KEY(context_id);
 ANALYZE pg_temp.pe361_stage;
 -- Serialize planners for the same cycle; workers retain original task row locks.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_cycle::text,36123));
 INSERT INTO public.price_collection_tasks(cycle,collection_key,provider,budget_key,merchant,gtin,store,scope,item_id,indicative,watch_count,cost,max_attempts)
 SELECT p_cycle,'pe23:'||r.context_id,r.provider,r.budget_key,r.official_domain,r.gtin,substring(r.zone_key from 7),'local',r.item_id,true,r.watch_count,r.cost,1
 FROM pg_temp.pe361_stage r ORDER BY r.context_id ON CONFLICT(cycle,collection_key) DO NOTHING;
 -- Lock matching untouched tasks in the original deterministic context order.
 CREATE TEMP TABLE pe361_locked ON COMMIT DROP AS
 SELECT t.id,r.context_id FROM pg_temp.pe361_stage r JOIN public.price_collection_tasks t
 ON t.cycle=p_cycle AND t.collection_key='pe23:'||r.context_id
 WHERE t.status IN ('queued','blocked_budget') AND t.attempts=0 AND t.provider=r.provider AND t.item_id=r.item_id
 ORDER BY r.context_id FOR UPDATE OF t;
 ALTER TABLE pg_temp.pe361_locked ADD PRIMARY KEY(id);
 ANALYZE pg_temp.pe361_locked;
 INSERT INTO public.pe22_task_watch_bindings(task_id,user_id,watch_id,context_id)
 SELECT k.id,x.user_id,x.watch_id,k.context_id FROM pg_temp.pe361_locked k
 JOIN pg_temp.pe361_watches x ON x.context_id=k.context_id
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS links=ROW_COUNT;
 UPDATE public.price_collection_tasks t SET watch_count=c.n
 FROM (SELECT b.task_id,count(*) AS n FROM public.pe22_task_watch_bindings b JOIN pg_temp.pe361_locked k ON k.id=b.task_id GROUP BY b.task_id) c
 WHERE t.id=c.task_id;
 DROP TABLE pg_temp.pe361_locked;
 DROP TABLE pg_temp.pe361_stage;
 DROP TABLE pg_temp.pe361_watches;
 RETURN jsonb_build_object('status','planned','contexts',n,'new_links',links,'pending',(SELECT count(*) FROM public.price_collection_tasks WHERE cycle=p_cycle AND collection_key LIKE 'pe23:%' AND status IN ('queued','blocked_budget') AND run_after<=now()));
END $$;
REVOKE ALL ON FUNCTION public.pe23_plan(date,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe23_plan(date,boolean) TO service_role;

-- SOURCE: sql_candidats/scripts/pe33/global-budget.sql
-- Candidate only. Install on a clean, isolated PE32 database, never on production.

LOCK TABLE public.pe22_dispatches IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM public.pe22_dispatches) THEN RAISE EXCEPTION 'PE33 requires historical reconciliation before installation'; END IF; END $$;
CREATE TABLE public.pe33_budget (
 id integer PRIMARY KEY CHECK(id=1), enabled boolean NOT NULL DEFAULT false,
 cap numeric NOT NULL CHECK(cap>=0 AND cap::text NOT IN ('NaN','Infinity','-Infinity')),
 committed numeric NOT NULL DEFAULT 0 CHECK(committed>=0 AND committed::text NOT IN ('NaN','Infinity','-Infinity'))
);
INSERT INTO public.pe33_budget(id,cap) VALUES(1,0);
CREATE TABLE public.pe33_rates(provider text PRIMARY KEY, cad_per_credit numeric NOT NULL CHECK(cad_per_credit>0 AND cad_per_credit::text NOT IN ('NaN','Infinity','-Infinity')));
CREATE TABLE public.pe33_ledger(task_id uuid NOT NULL, attempt integer NOT NULL, rate numeric NOT NULL, reserved_cad numeric NOT NULL, actual_cad numeric, state text NOT NULL CHECK(state IN ('reserved','uncertain','settled')), PRIMARY KEY(task_id,attempt), FOREIGN KEY(task_id,attempt) REFERENCES public.pe22_dispatches(task_id,attempt));
ALTER TABLE public.pe33_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pe33_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pe33_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pe33_budget,public.pe33_rates,public.pe33_ledger FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.pe22_dispatch(uuid,text,integer) RENAME TO pe33_dispatch_inner;
ALTER FUNCTION public.pe22_settle(uuid,text,integer,numeric,boolean) RENAME TO pe33_settle_inner;
REVOKE ALL ON FUNCTION public.pe33_dispatch_inner(uuid,text,integer),public.pe33_settle_inner(uuid,text,integer,numeric,boolean) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pe22_dispatch(p_task uuid,p_worker text,p_attempt integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.pe33_budget%ROWTYPE; t public.price_collection_tasks%ROWTYPE; r numeric; amount numeric;
BEGIN
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND OR NOT b.enabled THEN RETURN false; END IF;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.engine_controls WHERE engine_key=t.budget_key FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task FOR UPDATE;
 SELECT cad_per_credit INTO r FROM public.pe33_rates WHERE provider=t.provider FOR SHARE;
 IF NOT FOUND OR t.cost IS NULL OR t.cost<=0 OR t.cost::text IN ('NaN','Infinity','-Infinity') THEN RETURN false; END IF;
 amount:=ceil(t.cost*r*1000000)/1000000;
 IF b.committed+amount>b.cap THEN RETURN false; END IF;
 IF NOT public.pe33_dispatch_inner(p_task,p_worker,p_attempt) THEN RETURN false; END IF;
 INSERT INTO public.pe33_ledger VALUES(p_task,p_attempt,r,amount,NULL,'reserved');
 UPDATE public.pe33_budget SET committed=committed+amount WHERE id=1;
 RETURN true;
END $$;
CREATE FUNCTION public.pe22_settle(p_task uuid,p_worker text,p_attempt integer,p_charged numeric,p_known boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE l public.pe33_ledger%ROWTYPE; actual numeric;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO l FROM public.pe33_ledger WHERE task_id=p_task AND attempt=p_attempt FOR UPDATE;
 IF NOT FOUND OR l.state<>'reserved' THEN RETURN false; END IF;
 IF NOT public.pe33_settle_inner(p_task,p_worker,p_attempt,p_charged,p_known) THEN RETURN false; END IF;
 IF p_known IS DISTINCT FROM true OR p_charged IS NULL OR p_charged<0 OR p_charged::text IN ('NaN','Infinity','-Infinity') THEN
 UPDATE public.pe33_ledger SET state='uncertain' WHERE task_id=p_task AND attempt=p_attempt;
 ELSE
 actual:=ceil(p_charged*l.rate*1000000)/1000000;
 UPDATE public.pe33_ledger SET state='settled',actual_cad=actual WHERE task_id=p_task AND attempt=p_attempt;
 UPDATE public.pe33_budget SET committed=committed-l.reserved_cad+actual, enabled=enabled AND actual<=l.reserved_cad AND committed-l.reserved_cad+actual<=cap WHERE id=1;
 END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.pe22_dispatch(uuid,text,integer),public.pe22_settle(uuid,text,integer,numeric,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe22_dispatch(uuid,text,integer),public.pe22_settle(uuid,text,integer,numeric,boolean) TO service_role;


-- SOURCE: sql_candidats/scripts/pe36/reconcile.sql
-- Candidate, owner-only manual reconciliation. Not a production migration.

CREATE TABLE public.pe36_reconciliation (
 task_id uuid NOT NULL, attempt integer NOT NULL, evidence_ref text NOT NULL UNIQUE CHECK(length(btrim(evidence_ref)) BETWEEN 1 AND 200),
 charged_credits numeric NOT NULL, actual_cad numeric NOT NULL, reconciled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(task_id,attempt), FOREIGN KEY(task_id,attempt) REFERENCES public.pe33_ledger(task_id,attempt)
);
ALTER TABLE public.pe36_reconciliation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pe36_reconciliation FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pe36_reconcile(p_task uuid,p_attempt integer,p_charged numeric,p_evidence text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.pe33_budget%ROWTYPE; t public.price_collection_tasks%ROWTYPE; d public.pe22_dispatches%ROWTYPE; l public.pe33_ledger%ROWTYPE; actual numeric;
BEGIN
 IF p_charged IS NULL OR p_charged<0 OR p_charged::text IN ('NaN','Infinity','-Infinity') OR p_evidence IS NULL OR length(btrim(p_evidence)) NOT BETWEEN 1 AND 200 THEN RETURN false; END IF;
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public.engine_controls WHERE engine_key=t.budget_key FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task FOR UPDATE;
 SELECT * INTO d FROM public.pe22_dispatches WHERE task_id=p_task AND attempt=p_attempt FOR UPDATE;
 IF NOT FOUND OR d.state NOT IN ('uncertain','dispatched') OR t.attempts<>p_attempt OR t.status<>'uncertain' THEN RETURN false; END IF;
 SELECT * INTO l FROM public.pe33_ledger WHERE task_id=p_task AND attempt=p_attempt FOR UPDATE;
 IF NOT FOUND OR l.state NOT IN ('uncertain','reserved') THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.pe36_reconciliation WHERE evidence_ref=btrim(p_evidence)) THEN RETURN false; END IF;
 actual:=ceil(p_charged*l.rate*1000000)/1000000;
 INSERT INTO public.pe36_reconciliation(task_id,attempt,evidence_ref,charged_credits,actual_cad) VALUES(p_task,p_attempt,btrim(p_evidence),p_charged,actual);
 UPDATE public.pe33_ledger SET state='settled',actual_cad=actual WHERE task_id=p_task AND attempt=p_attempt;
 UPDATE public.pe22_dispatches SET state='settled',charged=p_charged WHERE task_id=p_task AND attempt=p_attempt;
 UPDATE public.price_collection_tasks SET status='done',outcome='billing_reconciled_no_price',credits_spent=p_charged,lease_owner=NULL,lease_expires_at=NULL,completed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=p_task;
 UPDATE public.pe33_budget SET committed=committed-l.reserved_cad+actual,enabled=enabled AND actual<=l.reserved_cad AND committed-l.reserved_cad+actual<=cap WHERE id=1;
 IF p_charged>d.reserved THEN UPDATE public.engine_controls SET status='paused',pause_reason='charge_exceeds_reservation' WHERE engine_key=t.budget_key; END IF;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.pe36_reconcile(uuid,integer,numeric,text) FROM PUBLIC,anon,authenticated,service_role;


-- SOURCE: sql_candidats/scripts/pe371/finance-grants.sql
-- Strip these inherited default grants explicitly, including internal dispatch paths.
REVOKE ALL ON FUNCTION public.pe22_dispatch_v3(uuid,text,integer),public.pe33_dispatch_inner(uuid,text,integer),public.pe33_settle_inner(uuid,text,integer,numeric,boolean),public.pe36_reconcile(uuid,integer,numeric,text) FROM PUBLIC,anon,authenticated,service_role;

-- SOURCE: sql_candidats/scripts/pe38/activation.sql
-- Candidate only. Explicit owner approval; no transport or budget activation.

CREATE FUNCTION public.pe38_activate_watch(p_user uuid,p_watch uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE w public.price_watches%ROWTYPE;
BEGIN
 IF p_user IS NULL OR p_watch IS NULL THEN RETURN false; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user::text,2711));
 SELECT * INTO w FROM public.price_watches WHERE id=p_watch AND user_id=p_user FOR UPDATE;
 IF NOT FOUND OR w.status NOT IN ('not_monitored','watching') OR NOT w.identity_confirmed THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.monitoring_revocation_audit WHERE watch_id=p_watch AND user_id=p_user) THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(p_user) a WHERE a.watch_id=p_watch AND a.context_id=w.price_context_id AND a.deadline=w.watch_until AND a.deadline>=(now() AT TIME ZONE 'UTC')::date) THEN RETURN false; END IF;
 IF w.status='not_monitored' THEN UPDATE public.price_watches SET status='watching' WHERE id=p_watch; END IF;
 RETURN EXISTS(SELECT 1 FROM public.price_watches WHERE id=p_watch AND status='watching');
END $$;
REVOKE ALL ON FUNCTION public.pe38_activate_watch(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.pe38_stop_revoked_watch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.revoked_at IS NOT NULL THEN
 UPDATE public.price_watches SET status='not_monitored' WHERE id=NEW.watch_id AND user_id=NEW.user_id AND status='watching';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.pe38_stop_revoked_watch() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER pe38_stop_revoked_watch AFTER UPDATE OF revoked_at ON public.monitoring_authorizations FOR EACH ROW EXECUTE FUNCTION public.pe38_stop_revoked_watch();


-- SOURCE: sql_candidats/scripts/launch/publication.sql
-- Lab candidate, operator only. No provider transport or automatic deployment.

CREATE TABLE public.launch_publication_journal (
 task_id uuid NOT NULL, attempt integer NOT NULL, observation_id uuid NOT NULL UNIQUE REFERENCES public.price_observations(id),
 evidence jsonb NOT NULL, PRIMARY KEY(task_id,attempt), FOREIGN KEY(task_id,attempt) REFERENCES public.pe33_ledger(task_id,attempt)
);
ALTER TABLE public.launch_publication_journal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.launch_publication_journal FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE public.launch_dispatch_context (
 task_id uuid NOT NULL, attempt integer NOT NULL, context_id uuid NOT NULL, context_snapshot jsonb NOT NULL,
 dispatched_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(task_id,attempt), FOREIGN KEY(task_id,attempt) REFERENCES public.pe22_dispatches(task_id,attempt)
);
ALTER TABLE public.launch_dispatch_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.launch_dispatch_context FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.launch_capture_dispatch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 INSERT INTO public.launch_dispatch_context(task_id,attempt,context_id,context_snapshot)
 SELECT NEW.task_id,NEW.attempt,c.id,to_jsonb(c)||jsonb_build_object('gtin',p.gtin,'provider',t.provider,'item_id',t.item_id)
 FROM public.price_collection_tasks t JOIN public.price_contexts c ON t.collection_key='pe23:'||c.id JOIN public.products p ON p.id=c.product_id
 WHERE t.id=NEW.task_id AND btrim(c.variant_key)<>'';
 IF NOT FOUND THEN RAISE EXCEPTION 'dispatch context missing'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.launch_capture_dispatch() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER launch_capture_dispatch AFTER INSERT ON public.pe22_dispatches FOR EACH ROW EXECUTE FUNCTION public.launch_capture_dispatch();
CREATE FUNCTION public.launch_publish_reviewed(p_task uuid,p_attempt integer,p_context uuid,p_proof jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.price_collection_tasks%ROWTYPE; d public.pe22_dispatches%ROWTYPE; l public.pe33_ledger%ROWTYPE; c public.price_contexts%ROWTYPE; u uuid; g text; domain text; stamp timestamptz; price numeric; oid uuid; old public.launch_publication_journal%ROWTYPE; snap public.launch_dispatch_context%ROWTYPE;
BEGIN
 IF p_task IS NULL OR p_attempt IS NULL OR p_attempt<1 OR p_context IS NULL OR jsonb_typeof(p_proof) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
 -- Lock authorization owners before rechecking the current watch state.
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM public.engine_controls WHERE engine_key=t.budget_key FOR UPDATE;
 SELECT * INTO t FROM public.price_collection_tasks WHERE id=p_task FOR UPDATE;
 IF NOT FOUND OR t.attempts<>p_attempt OR t.status<>'done' OR t.outcome IS DISTINCT FROM 'billing_settled' THEN RETURN NULL; END IF;
 SELECT * INTO d FROM public.pe22_dispatches WHERE task_id=p_task AND attempt=p_attempt FOR UPDATE;
 IF NOT FOUND OR d.state<>'settled' OR d.charged IS NULL OR d.charged::text IN ('NaN','Infinity','-Infinity') OR d.charged<0 OR d.charged>d.reserved OR t.credits_spent IS DISTINCT FROM d.charged THEN RETURN NULL; END IF;
 SELECT * INTO l FROM public.pe33_ledger WHERE task_id=p_task AND attempt=p_attempt FOR UPDATE;
 IF NOT FOUND OR l.state<>'settled' OR l.actual_cad IS NULL OR l.actual_cad::text IN ('NaN','Infinity','-Infinity') OR l.actual_cad<0 OR l.actual_cad>l.reserved_cad OR l.actual_cad<>ceil(d.charged*l.rate*1000000)/1000000 THEN RETURN NULL; END IF;
 FOR u IN SELECT DISTINCT user_id FROM public.pe22_task_watch_bindings WHERE task_id=p_task ORDER BY user_id LOOP
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(u::text,2711)); END LOOP;
 SELECT * INTO c FROM public.price_contexts WHERE id=p_context FOR SHARE;
 IF NOT FOUND OR NOT c.is_complete OR btrim(c.variant_key)='' OR c.country<>'CA' OR c.currency<>'CAD' OR c.seller<>'merchant' OR c.channel<>'online' OR c.zone_key IS DISTINCT FROM ('store:'||t.store) OR t.collection_key IS DISTINCT FROM ('pe23:'||c.id) THEN RETURN NULL; END IF;
 SELECT gtin INTO g FROM public.products WHERE id=c.product_id;
 SELECT official_domain INTO domain FROM public.merchants WHERE id=c.merchant_id;
 IF g IS NULL OR g<>t.gtin OR g !~ '^([0-9]{8}|[0-9]{12}|[0-9]{13}|[0-9]{14})$' OR domain IS DISTINCT FROM 'walmart.ca' OR t.merchant IS DISTINCT FROM domain OR t.scope<>'local' OR NOT t.indicative OR t.provider NOT IN ('bluecart_walmart_ca','scavio_walmart_ca') THEN RETURN NULL; END IF;
 SELECT * INTO snap FROM public.launch_dispatch_context WHERE task_id=p_task AND attempt=p_attempt;
 IF NOT FOUND OR snap.context_id<>p_context OR snap.context_snapshot IS DISTINCT FROM (to_jsonb(c)||jsonb_build_object('gtin',g,'provider',t.provider,'item_id',t.item_id)) THEN RETURN NULL; END IF;
 IF (SELECT sum(substring(g from i for 1)::integer * CASE WHEN (length(g)-i)%2=1 THEN 3 ELSE 1 END) FROM generate_series(1,length(g)) i)%10<>0 THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings b CROSS JOIN LATERAL public.monitoring_authorized_plan(b.user_id) a JOIN public.price_watches w ON w.id=a.watch_id WHERE b.task_id=p_task AND b.context_id=p_context AND a.watch_id=b.watch_id AND a.context_id=p_context AND w.status='watching' AND w.user_id=b.user_id AND a.deadline >= (now() AT TIME ZONE 'UTC')::date) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.product_source_lookups k WHERE k.source=t.provider AND k.gtin='match:'||g AND k.found AND k.payload->>'status'='confirmed' AND k.payload->>'upc'=g AND k.payload->>'item_id'=t.item_id AND k.payload->>'variant_key'=c.variant_key AND k.fetched_at BETWEEN now()-interval '24 hours' AND now()) THEN RETURN NULL; END IF;
 IF p_proof->>'task_id' IS DISTINCT FROM p_task::text OR p_proof->>'attempt' IS DISTINCT FROM p_attempt::text OR p_proof->>'provider' IS DISTINCT FROM t.provider OR p_proof->>'item_id' IS DISTINCT FROM t.item_id OR p_proof->>'gtin' IS DISTINCT FROM g OR p_proof->>'variant_key' IS DISTINCT FROM c.variant_key OR p_proof->>'seller' IS DISTINCT FROM c.seller OR p_proof->>'zone_key' IS DISTINCT FROM c.zone_key OR p_proof->>'channel' IS DISTINCT FROM c.channel OR p_proof->>'currency' IS DISTINCT FROM c.currency OR p_proof->>'usage_rights' IS DISTINCT FROM 'internal_use_and_mutualization' OR p_proof->>'kind' IS DISTINCT FROM 'advertised' OR p_proof->'available' IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(p_proof->'unit_price') IS DISTINCT FROM 'number' THEN RETURN NULL; END IF;
 BEGIN stamp:=(p_proof->>'fetched_at')::timestamptz; price:=(p_proof->>'unit_price')::numeric; EXCEPTION WHEN OTHERS THEN RETURN NULL; END;
 IF stamp IS NULL OR stamp<snap.dispatched_at OR stamp>clock_timestamp() OR stamp<clock_timestamp()-interval '24 hours' OR price IS NULL OR price<=0 OR price>1000000 OR price<>round(price,2) THEN RETURN NULL; END IF;
 SELECT * INTO old FROM public.launch_publication_journal WHERE task_id=p_task AND attempt=p_attempt;
 IF FOUND THEN IF old.evidence=p_proof THEN RETURN old.observation_id; ELSE RETURN NULL; END IF; END IF;
 INSERT INTO public.price_observations(observation_key,price_context_id,merchant_id,kind,source,reliability,license,usage_rights,identity_confirmed,observed_on,unit_price,currency,evidence)
 VALUES('launch-reviewed:'||p_task||':'||p_attempt,p_context,c.merchant_id,'advertised',t.provider,'reviewed_provider','operator_review_required','internal_use_and_mutualization',true,(stamp AT TIME ZONE 'UTC')::date,price,c.currency,p_proof) RETURNING id INTO oid;
 INSERT INTO public.launch_publication_journal VALUES(p_task,p_attempt,oid,p_proof);
 RETURN oid;
END $$;
REVOKE ALL ON FUNCTION public.launch_publish_reviewed(uuid,integer,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;


-- SOURCE: sql_candidats/scripts/launch/variant-planner.sql
-- Candidate replacement AFTER legacy regression. No activation or transport.

-- PE-36.1 candidate: preserve existing exact authorization and provider rules.
-- Install after 08_native_plan.sql. No provider calls. Historical migration unchanged.
CREATE OR REPLACE FUNCTION public.pe23_plan(p_cycle date, p_dry_run boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer:=0; links integer:=0;
BEGIN
 IF p_cycle IS NULL OR p_cycle NOT BETWEEN (now() AT TIME ZONE 'UTC')::date-1 AND (now() AT TIME ZONE 'UTC')::date THEN RAISE EXCEPTION 'invalid cycle'; END IF;
 IF p_dry_run IS DISTINCT FROM false THEN
 SELECT count(*) INTO n FROM (
 WITH grouped_watches AS MATERIALIZED (SELECT x.context_id,count(*) AS watch_count FROM (
 WITH authorized AS MATERIALIZED (
 SELECT a.user_id,p.watch_id,p.context_id,p.deadline
 FROM (SELECT DISTINCT user_id FROM public.monitoring_authorizations WHERE revoked_at IS NULL) a
 CROSS JOIN LATERAL public.monitoring_authorized_plan(a.user_id) p
 )
 SELECT p.user_id,p.watch_id,p.context_id
 FROM authorized p
 JOIN public.price_watches w ON w.id=p.watch_id AND w.user_id=p.user_id AND w.price_context_id=p.context_id
 WHERE p.deadline >= (now() AT TIME ZONE 'UTC')::date AND w.status='watching' AND w.identity_confirmed
 ) x GROUP BY x.context_id), grouped AS MATERIALIZED (
 SELECT g.context_id,g.watch_count,c.zone_key,c.variant_key,m.official_domain,pr.gtin
 FROM grouped_watches g
 JOIN public.price_contexts c ON c.id=g.context_id
 JOIN public.merchants m ON m.id=c.merchant_id
 JOIN public.products pr ON pr.id=c.product_id
 WHERE c.is_complete AND c.country='CA' AND c.currency='CAD' AND c.channel='online' AND c.seller='merchant' AND btrim(c.variant_key)<>''
 AND m.official_domain='walmart.ca' AND c.zone_key ~ '^store:[0-9]+$' AND pr.gtin ~ '^[0-9]{8,14}$'
 )
 SELECT g.*, k.provider,k.budget_key,k.cost,k.item_id FROM grouped g
 CROSS JOIN LATERAL (
 SELECT v.provider,v.budget_key,v.cost,l.payload->>'item_id' AS item_id
 FROM (VALUES ('bluecart_walmart_ca','bluecart_budget',1),('scavio_walmart_ca','scavio_budget',2)) v(provider,budget_key,cost)
 JOIN public.product_source_lookups l ON l.source=v.provider AND l.gtin='match:'||g.gtin AND l.found
 JOIN public.engine_controls e ON e.engine_key=v.budget_key AND e.status='active'
 WHERE l.payload->>'status'='confirmed' AND l.payload->>'upc' ~ '^[0-9]{8,14}$'
 AND l.payload->>'upc'=g.gtin AND l.payload->>'variant_key'=g.variant_key AND nullif(l.payload->>'item_id','') IS NOT NULL
 AND l.fetched_at BETWEEN now()-interval '24 hours' AND now()
 AND (v.provider<>'scavio_walmart_ca' OR nullif(e.details->'postal_codes'->>substring(g.zone_key from 7),'') IS NOT NULL)
 -- No guessed SKU, no use of a match from another provider.
 ORDER BY v.cost,v.provider,l.fetched_at DESC LIMIT 1) k
 ) q;
 RETURN jsonb_build_object('status','dry_run','contexts',n,'new_links',0,'pending',0);
 END IF;
 -- No IF NOT EXISTS: a caller-controlled name collision fails closed. All references explicitly qualified.
 CREATE TEMP TABLE pe361_watches ON COMMIT DROP AS
 WITH authorized AS MATERIALIZED (
 SELECT a.user_id,p.watch_id,p.context_id,p.deadline
 FROM (SELECT DISTINCT user_id FROM public.monitoring_authorizations WHERE revoked_at IS NULL) a
 CROSS JOIN LATERAL public.monitoring_authorized_plan(a.user_id) p
 )
 SELECT p.user_id,p.watch_id,p.context_id
 FROM authorized p
 JOIN public.price_watches w ON w.id=p.watch_id AND w.user_id=p.user_id AND w.price_context_id=p.context_id
 WHERE p.deadline >= (now() AT TIME ZONE 'UTC')::date AND w.status='watching' AND w.identity_confirmed;
 ANALYZE pg_temp.pe361_watches;
 CREATE TEMP TABLE pe361_stage ON COMMIT DROP AS
 WITH grouped_watches AS MATERIALIZED (SELECT context_id,count(*) AS watch_count FROM pg_temp.pe361_watches GROUP BY context_id), grouped AS MATERIALIZED (
 SELECT g.context_id,g.watch_count,c.zone_key,c.variant_key,m.official_domain,pr.gtin
 FROM grouped_watches g
 JOIN public.price_contexts c ON c.id=g.context_id
 JOIN public.merchants m ON m.id=c.merchant_id
 JOIN public.products pr ON pr.id=c.product_id
 WHERE c.is_complete AND c.country='CA' AND c.currency='CAD' AND c.channel='online' AND c.seller='merchant' AND btrim(c.variant_key)<>''
 AND m.official_domain='walmart.ca' AND c.zone_key ~ '^store:[0-9]+$' AND pr.gtin ~ '^[0-9]{8,14}$'
 )
 SELECT g.*, k.provider,k.budget_key,k.cost,k.item_id FROM grouped g
 CROSS JOIN LATERAL (
 SELECT v.provider,v.budget_key,v.cost,l.payload->>'item_id' AS item_id
 FROM (VALUES ('bluecart_walmart_ca','bluecart_budget',1),('scavio_walmart_ca','scavio_budget',2)) v(provider,budget_key,cost)
 JOIN public.product_source_lookups l ON l.source=v.provider AND l.gtin='match:'||g.gtin AND l.found
 JOIN public.engine_controls e ON e.engine_key=v.budget_key AND e.status='active'
 WHERE l.payload->>'status'='confirmed' AND l.payload->>'upc' ~ '^[0-9]{8,14}$'
 AND l.payload->>'upc'=g.gtin AND l.payload->>'variant_key'=g.variant_key AND nullif(l.payload->>'item_id','') IS NOT NULL
 AND l.fetched_at BETWEEN now()-interval '24 hours' AND now()
 AND (v.provider<>'scavio_walmart_ca' OR nullif(e.details->'postal_codes'->>substring(g.zone_key from 7),'') IS NOT NULL)
 -- No guessed SKU, no use of a match from another provider.
 ORDER BY v.cost,v.provider,l.fetched_at DESC LIMIT 1) k;
 GET DIAGNOSTICS n=ROW_COUNT;
 ALTER TABLE pg_temp.pe361_stage ADD PRIMARY KEY(context_id);
 ANALYZE pg_temp.pe361_stage;
 -- Serialize planners for the same cycle; workers retain original task row locks.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_cycle::text,36123));
 INSERT INTO public.price_collection_tasks(cycle,collection_key,provider,budget_key,merchant,gtin,store,scope,item_id,indicative,watch_count,cost,max_attempts)
 SELECT p_cycle,'pe23:'||r.context_id,r.provider,r.budget_key,r.official_domain,r.gtin,substring(r.zone_key from 7),'local',r.item_id,true,r.watch_count,r.cost,1
 FROM pg_temp.pe361_stage r ORDER BY r.context_id ON CONFLICT(cycle,collection_key) DO NOTHING;
 -- Lock matching untouched tasks in the original deterministic context order.
 CREATE TEMP TABLE pe361_locked ON COMMIT DROP AS
 SELECT t.id,r.context_id FROM pg_temp.pe361_stage r JOIN public.price_collection_tasks t
 ON t.cycle=p_cycle AND t.collection_key='pe23:'||r.context_id
 WHERE t.status IN ('queued','blocked_budget') AND t.attempts=0 AND t.provider=r.provider AND t.item_id=r.item_id
 ORDER BY r.context_id FOR UPDATE OF t;
 ALTER TABLE pg_temp.pe361_locked ADD PRIMARY KEY(id);
 ANALYZE pg_temp.pe361_locked;
 INSERT INTO public.pe22_task_watch_bindings(task_id,user_id,watch_id,context_id)
 SELECT k.id,x.user_id,x.watch_id,k.context_id FROM pg_temp.pe361_locked k
 JOIN pg_temp.pe361_watches x ON x.context_id=k.context_id
 ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS links=ROW_COUNT;
 UPDATE public.price_collection_tasks t SET watch_count=c.n
 FROM (SELECT b.task_id,count(*) AS n FROM public.pe22_task_watch_bindings b JOIN pg_temp.pe361_locked k ON k.id=b.task_id GROUP BY b.task_id) c
 WHERE t.id=c.task_id;
 DROP TABLE pg_temp.pe361_locked;
 DROP TABLE pg_temp.pe361_stage;
 DROP TABLE pg_temp.pe361_watches;
 RETURN jsonb_build_object('status','planned','contexts',n,'new_links',links,'pending',(SELECT count(*) FROM public.price_collection_tasks WHERE cycle=p_cycle AND collection_key LIKE 'pe23:%' AND status IN ('queued','blocked_budget') AND run_after<=now()));
END $$;
REVOKE ALL ON FUNCTION public.pe23_plan(date,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pe23_plan(date,boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.pe22_task_authorized(p_task uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE u uuid;
BEGIN
 FOR u IN SELECT DISTINCT b.user_id FROM public.pe22_task_watch_bindings b WHERE b.task_id=p_task ORDER BY b.user_id LOOP
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(u::text,2711)); END LOOP;
 RETURN EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings b
 JOIN public.price_collection_tasks t ON t.id=b.task_id
 CROSS JOIN LATERAL public.monitoring_authorized_plan(b.user_id) p
 JOIN public.price_watches w ON w.id=p.watch_id AND w.user_id=b.user_id AND w.price_context_id=p.context_id
 JOIN public.price_contexts c ON c.id=p.context_id
 JOIN public.merchants m ON m.id=c.merchant_id JOIN public.products pr ON pr.id=c.product_id
 JOIN public.product_source_lookups l ON l.source=t.provider AND l.gtin='match:'||pr.gtin AND l.found
 WHERE b.task_id=p_task AND p.watch_id=b.watch_id AND p.context_id=b.context_id AND p.deadline >= (now() AT TIME ZONE 'UTC')::date
 AND t.collection_key='pe23:'||c.id AND t.merchant=m.official_domain AND m.official_domain='walmart.ca' AND t.gtin=pr.gtin
 AND c.zone_key='store:'||t.store AND c.channel='online' AND c.currency='CAD' AND c.country='CA' AND c.seller='merchant' AND btrim(c.variant_key)<>'' AND c.is_complete
 AND t.indicative AND t.scope='local' AND w.status='watching' AND w.identity_confirmed
 AND l.payload->>'status'='confirmed' AND l.payload->>'item_id'=t.item_id AND l.payload->>'upc' ~ '^[0-9]{8,14}$' AND l.payload->>'upc'=pr.gtin AND l.payload->>'variant_key'=c.variant_key AND l.fetched_at BETWEEN now()-interval '24 hours' AND now()
 AND ((t.provider='bluecart_walmart_ca' AND t.budget_key='bluecart_budget' AND t.cost=1) OR (t.provider='scavio_walmart_ca' AND t.budget_key='scavio_budget' AND t.cost=2)));
END $$;


DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.pe33_budget WHERE id=1 AND NOT enabled AND cap=0 AND committed=0) THEN RAISE EXCEPTION 'Budget not locked'; END IF;
 IF has_function_privilege('service_role','public.launch_publish_reviewed(uuid,integer,uuid,jsonb)','EXECUTE') OR has_function_privilege('service_role','public.pe38_activate_watch(uuid,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Operator RPC unexpectedly exposed'; END IF;
END $$;


-- Candidate, operator only. No provider transport, no automatic execution.
-- This deliberately creates only NEW provisional fiches; existing fiches are never overwritten.
-- Explicit operator evidence of user-facing rights, separate from internal-use rights.
CREATE TABLE public.launch_user_display_rights(provider text PRIMARY KEY,evidence_ref text NOT NULL CHECK(length(btrim(evidence_ref))>0),valid_until timestamptz NOT NULL);
ALTER TABLE public.launch_user_display_rights ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.launch_user_display_rights FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.launch_open_opportunity(p_observation uuid,p_watch uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE w public.price_watches%ROWTYPE; o public.price_observations%ROWTYPE; c public.price_contexts%ROWTYPE; r public.receipts%ROWTYPE; i public.receipt_items%ROWTYPE; p public.policies%ROWTYPE; j public.launch_publication_journal%ROWTYPE; prior numeric; amount numeric; oid uuid; stamp timestamptz; days integer; reasons jsonb; deadline date;
BEGIN
 IF p_observation IS NULL OR p_watch IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO w FROM public.price_watches WHERE id=p_watch;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(w.user_id::text,2711));
 SELECT * INTO w FROM public.price_watches WHERE id=p_watch FOR UPDATE;
 IF NOT FOUND OR w.status<>'watching' OR NOT w.identity_confirmed OR w.watch_until<(now() AT TIME ZONE 'UTC')::date THEN RETURN NULL; END IF;
 SELECT * INTO j FROM public.launch_publication_journal WHERE observation_id=p_observation;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.pe22_task_watch_bindings b CROSS JOIN LATERAL public.monitoring_authorized_plan(b.user_id) a WHERE b.task_id=j.task_id AND b.watch_id=w.id AND b.user_id=w.user_id AND b.context_id=w.price_context_id AND a.watch_id=w.id AND a.context_id=w.price_context_id AND a.deadline >= (now() AT TIME ZONE 'UTC')::date) THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.launch_user_display_rights a WHERE a.provider=j.evidence->>'provider' AND a.valid_until>clock_timestamp()) THEN RETURN NULL; END IF;
 SELECT * INTO o FROM public.price_observations WHERE id=p_observation FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO c FROM public.price_contexts WHERE id=w.price_context_id FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF o.price_context_id IS DISTINCT FROM c.id OR NOT c.is_complete OR c.channel<>'online' OR c.seller<>'merchant' OR c.zone_key NOT LIKE 'store:%' OR c.variant_key='' OR o.kind<>'advertised' OR NOT o.identity_confirmed OR o.evidence IS DISTINCT FROM j.evidence OR o.usage_rights<>'internal_use_and_mutualization' OR o.currency IS DISTINCT FROM c.currency OR o.merchant_id IS DISTINCT FROM c.merchant_id THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.launch_dispatch_context d JOIN public.products pr ON pr.id=c.product_id JOIN public.price_collection_tasks t ON t.id=j.task_id WHERE d.task_id=j.task_id AND d.attempt=j.attempt AND d.context_id=c.id AND d.context_snapshot=to_jsonb(c)||jsonb_build_object('gtin',pr.gtin,'provider',t.provider,'item_id',t.item_id)) THEN RETURN NULL; END IF;
 BEGIN stamp:=(j.evidence->>'fetched_at')::timestamptz; EXCEPTION WHEN OTHERS THEN RETURN NULL; END;
 IF stamp IS NULL OR stamp>clock_timestamp() OR stamp<clock_timestamp()-interval '24 hours' OR o.unit_price IS NULL OR o.unit_price<=0 OR o.unit_price>=w.paid_unit_price OR o.unit_price IS DISTINCT FROM (j.evidence->>'unit_price')::numeric THEN RETURN NULL; END IF;
 -- Never use an older reviewed price when a newer one exists, even if the newer one is not a drop.
 IF EXISTS(SELECT 1 FROM public.launch_publication_journal n JOIN public.price_observations no ON no.id=n.observation_id WHERE no.price_context_id=c.id AND (n.evidence->>'fetched_at')::timestamptz>stamp) THEN RETURN NULL; END IF;
 SELECT * INTO r FROM public.receipts WHERE id=w.receipt_id AND user_id=w.user_id FOR SHARE;
 SELECT * INTO i FROM public.receipt_items WHERE id=w.receipt_item_id AND receipt_id=w.receipt_id AND user_id=w.user_id FOR SHARE;
 IF r.id IS NULL OR i.id IS NULL OR r.duplicate_of_id IS NOT NULL OR r.duplicate_status<>'none' OR r.merchant_id IS DISTINCT FROM c.merchant_id OR r.currency IS DISTINCT FROM c.currency OR r.purchase_date IS DISTINCT FROM w.purchase_date OR i.line_kind<>'product' OR i.quantity IS NULL OR i.quantity<=0 OR i.unit_price IS DISTINCT FROM w.paid_unit_price THEN RETURN NULL; END IF;
 SELECT * INTO p FROM public.policies WHERE merchant_id=c.merchant_id AND is_active ORDER BY version DESC,id LIMIT 1 FOR SHARE;
 IF NOT FOUND OR p.data->'post_purchase' IS DISTINCT FROM 'true'::jsonb OR p.data->'own_price' IS DISTINCT FROM 'true'::jsonb OR p.data->>'start' IS DISTINCT FROM 'purchase' OR jsonb_typeof(p.data->'channels') IS DISTINCT FROM 'array' OR NOT (p.data->'channels' ? 'store' OR p.data->'channels' ? 'in_store') THEN RETURN NULL; END IF;
 IF coalesce(p.data->>'days','') !~ '^[0-9]{1,3}$' THEN RETURN NULL; END IF;
 days:=(p.data->>'days')::integer; deadline:=least(w.watch_until,w.purchase_date+days);
 IF (stamp AT TIME ZONE 'UTC')::date<=w.purchase_date OR (stamp AT TIME ZONE 'UTC')::date>deadline OR (now() AT TIME ZONE 'UTC')::date>deadline THEN RETURN NULL; END IF;
 -- Existing claims/fiches may be under concurrent user action: never overwrite either.
 IF EXISTS(SELECT 1 FROM public.refund_claims WHERE watch_id=w.id) OR EXISTS(SELECT 1 FROM public.refund_opportunities WHERE watch_id=w.id) THEN RETURN NULL; END IF;
 prior:=public.pe371_prior_refunds(w.id); IF prior IS NULL OR prior<0 THEN RETURN NULL; END IF;
 amount:=round((w.paid_unit_price-o.unit_price)*i.quantity-prior,2); IF amount<=0 THEN RETURN NULL; END IF;
 reasons:='["online_price_to_confirm_in_store","channel_unconfirmed","exclusions_unconfirmed","conditions_to_present","automatic_eligibility_disabled"]'::jsonb;
 INSERT INTO public.refund_opportunities(watch_id,user_id,receipt_id,receipt_item_id,merchant_id,policy_id,status,reasons,paid_unit_price,observed_unit_price,quantity,potential_amount,currency,claim_deadline,evidence,history)
 VALUES(w.id,w.user_id,w.receipt_id,w.receipt_item_id,c.merchant_id,p.id,'to_confirm_in_store',reasons,w.paid_unit_price,o.unit_price,i.quantity,amount,c.currency,deadline,jsonb_build_object('source','launch_reviewed','observation_id',o.id,'observed_at',stamp),jsonb_build_array(jsonb_build_object('at',now(),'event','opened','price',o.unit_price,'amount',amount))) ON CONFLICT(watch_id) DO NOTHING RETURNING id INTO oid;
 IF oid IS NULL THEN RETURN NULL; END IF;
 INSERT INTO public.notifications(user_id,kind,title,body,opportunity_id,receipt_id,dedupe_key,push_status)
 VALUES(w.user_id,'refund_opportunity','Remboursement potentiel — À confirmer en magasin','Une baisse de prix a été relevée. Consultez votre ticket pour vérifier le remboursement potentiel.',oid,w.receipt_id,'refund_opportunity:'||w.id||':'||round(o.unit_price*100)::bigint,CASE WHEN EXISTS(SELECT 1 FROM public.profiles WHERE id=w.user_id AND notifications_enabled=false) THEN 'disabled_by_user' ELSE 'awaiting_provider' END) ON CONFLICT(dedupe_key) DO NOTHING;
 RETURN oid;
END $$;
REVOKE ALL ON FUNCTION public.launch_open_opportunity(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;


-- Single-watch pilot. Default off. Only database operator can set scope.
CREATE TABLE public.launch_pilot_control(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),enabled boolean NOT NULL DEFAULT false,watch_id uuid REFERENCES public.price_watches(id));
INSERT INTO public.launch_pilot_control(singleton) VALUES(true);
ALTER TABLE public.launch_pilot_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.launch_pilot_control FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.launch_pilot_tick() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE cfg public.launch_pilot_control%ROWTYPE; obs uuid; oid uuid;
BEGIN
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton FOR UPDATE;
 IF NOT FOUND OR NOT cfg.enabled OR cfg.watch_id IS NULL THEN RETURN jsonb_build_object('status','disabled'); END IF;
 SELECT j.observation_id INTO obs FROM public.launch_publication_journal j
 JOIN public.price_observations o ON o.id=j.observation_id
 JOIN public.price_watches w ON w.price_context_id=o.price_context_id AND w.id=cfg.watch_id
 ORDER BY (j.evidence->>'fetched_at')::timestamptz DESC,j.observation_id LIMIT 1;
 IF obs IS NULL THEN RETURN jsonb_build_object('status','no_observation'); END IF;
 oid:=public.launch_open_opportunity(obs,cfg.watch_id);
 RETURN jsonb_build_object('status',CASE WHEN oid IS NULL THEN 'no_change' ELSE 'opened' END);
END $$;
REVOKE ALL ON FUNCTION public.launch_pilot_tick() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.launch_pilot_tick() TO service_role;

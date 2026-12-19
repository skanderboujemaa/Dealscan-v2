--
-- PostgreSQL database dump
--

\restrict NPVDoXVGX8JFjMlEbUKIirbqZ0yTmnAq1e8ZW2eDiwn4cP2gGdXYQMXgl67iEc0

-- Dumped from database version 17.12
-- Dumped by pg_dump version 17.12

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: app_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.app_role AS ENUM (
    'admin',
    'user'
);


--
-- Name: acquire_receipt_worker(text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.acquire_receipt_worker(p_worker text, p_lease_seconds integer) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  update public.engine_controls
  set lease_owner = p_worker,
      lease_expires_at = now() + make_interval(secs => greatest(60, least(p_lease_seconds, 900))),
      updated_at = now()
  where engine_key = 'receipt_worker'
    and status = 'active'
    and (lease_owner is null or lease_expires_at < now());
  return found;
end;
$$;


--
-- Name: authorize_monitoring_pilot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.authorize_monitoring_pilot(p_user_id uuid, p_watch_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE e record; q jsonb; existing public.monitoring_authorizations%ROWTYPE;
BEGIN
 IF p_user_id IS NULL OR p_watch_id IS NULL THEN RAISE EXCEPTION 'invalid_selection'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,2711));
 IF EXISTS(SELECT 1 FROM public.monitoring_revocation_audit WHERE watch_id=p_watch_id AND user_id=p_user_id) THEN RAISE EXCEPTION 'authorization_revoked'; END IF;
 -- Lock original data and context before checking exact eligibility; same order as 0027.
 PERFORM w.id FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 JOIN public.price_contexts c ON c.id=w.price_context_id
 WHERE w.id=p_watch_id AND w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 FOR UPDATE OF w,r,i,a,c;
 IF NOT FOUND THEN RAISE EXCEPTION 'selection_not_eligible'; END IF;
 SELECT * INTO e FROM public.monitoring_eligible_candidates(p_user_id) WHERE watch_id=p_watch_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'selection_not_eligible'; END IF;
 SELECT * INTO existing FROM public.monitoring_authorizations WHERE watch_id=p_watch_id;
 IF FOUND AND (existing.user_id<>p_user_id OR existing.context_id<>e.context_id OR existing.watch_key<>e.watch_key OR existing.deadline<>e.deadline) THEN
   RAISE EXCEPTION 'authorization_changed'; END IF;
 IF existing.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'authorization_revoked'; END IF;
 -- Existing RE-12 reservation is reused; if insert fails the quota debit rolls back too.
 q := public.reserve_monitoring_selection(p_user_id,ARRAY[p_watch_id]);
 INSERT INTO public.monitoring_authorizations(watch_id,user_id,watch_key,context_id,deadline)
 VALUES(p_watch_id,p_user_id,e.watch_key,e.context_id,e.deadline) ON CONFLICT(watch_id) DO NOTHING;
 RETURN q || jsonb_build_object('status','authorized_not_collected');
END $$;


--
-- Name: cap_ocr_reservation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cap_ocr_reservation() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE cap integer; reserved_at_now timestamptz; reservation_day date;
BEGIN
  IF (OLD.metrics ? 'ocrReservation') OR (OLD.metrics ? 'ocrExpenseId') OR NOT (NEW.metrics ? 'ocrReservation') THEN RETURN NEW; END IF;
  -- Shared configuration lock prevents a simultaneous change of cap. The
  -- counter row is updated atomically; capture failure rolls it back as well.
  SELECT daily_limit INTO cap FROM public.ocr_reservation_budget WHERE singleton FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OCR reservation budget missing'; END IF;
  reserved_at_now := clock_timestamp();
  reservation_day := (reserved_at_now AT TIME ZONE 'UTC')::date;
  NEW.metrics := jsonb_set(NEW.metrics, '{ocrReservation,reservedAt}', to_jsonb(reserved_at_now), true);
  IF cap = 0 THEN RETURN NULL; END IF;
  INSERT INTO public.ocr_reservation_daily_count AS c (day_utc, used) VALUES (reservation_day, 1)
  ON CONFLICT (day_utc) DO UPDATE SET used = c.used + 1
  WHERE cap IS NULL OR c.used < cap;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN NEW;
END;
$$;


--
-- Name: capture_ocr_expense(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.capture_ocr_expense() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE ledger_id uuid; usage jsonb;
BEGIN
  IF NOT (OLD.metrics ? 'ocrReservation') AND NOT (OLD.metrics ? 'ocrExpenseId') AND NEW.metrics ? 'ocrReservation' THEN
    INSERT INTO public.ocr_expense_ledger (reserved_at) VALUES ((NEW.metrics->'ocrReservation'->>'reservedAt')::timestamptz) RETURNING id INTO ledger_id;
    NEW.metrics := jsonb_set(NEW.metrics, '{ocrExpenseId}', to_jsonb(ledger_id), true);
  ELSIF OLD.metrics ? 'ocrExpenseId' THEN
    -- Keep the original link even if a later metrics writer omits it.
    ledger_id := (OLD.metrics->>'ocrExpenseId')::uuid;
    NEW.metrics := jsonb_set(NEW.metrics, '{ocrExpenseId}', to_jsonb(ledger_id), true);
    IF OLD.metrics ? 'ocrReservation' THEN
      NEW.metrics := jsonb_set(NEW.metrics, '{ocrReservation}', OLD.metrics->'ocrReservation', true);
    END IF;
    IF NEW.metrics ? 'ocrRecordedAt' AND NEW.metrics ? 'ocrModel' THEN
      usage := NEW.metrics->'ocrUsage';
      UPDATE public.ocr_expense_ledger SET
        completed_at = clock_timestamp(),
        model = NEW.metrics->>'ocrModel',
        input_tokens = CASE WHEN jsonb_typeof(usage->'inputTokens') = 'number' THEN (usage->>'inputTokens')::bigint END,
        output_tokens = CASE WHEN jsonb_typeof(usage->'outputTokens') = 'number' THEN (usage->>'outputTokens')::bigint END,
        total_tokens = CASE WHEN jsonb_typeof(usage->'totalTokens') = 'number' THEN (usage->>'totalTokens')::bigint END
      WHERE id = ledger_id AND completed_at IS NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: price_collection_tasks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.price_collection_tasks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    cycle date NOT NULL,
    collection_key text NOT NULL,
    provider text NOT NULL,
    budget_key text NOT NULL,
    merchant text NOT NULL,
    gtin text NOT NULL,
    store text,
    scope text DEFAULT 'local'::text NOT NULL,
    item_id text NOT NULL,
    indicative boolean DEFAULT false NOT NULL,
    watch_count integer DEFAULT 1 NOT NULL,
    cost numeric DEFAULT 1 NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 3 NOT NULL,
    run_after timestamp with time zone DEFAULT now() NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    credits_spent numeric,
    duration_ms integer,
    outcome text,
    last_error text,
    result jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone
);


--
-- Name: claim_price_collection_tasks(text, text, text, date, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_price_collection_tasks(p_worker text, p_provider text, p_budget_key text, p_cycle date, p_limit integer DEFAULT 1, p_lease_seconds integer DEFAULT 150) RETURNS SETOF public.price_collection_tasks
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE ctl public.engine_controls%ROWTYPE; conc integer; running integer; reserved numeric; balance numeric; t public.price_collection_tasks%ROWTYPE; n integer := 0;
BEGIN
  SELECT * INTO ctl FROM public.engine_controls WHERE engine_key = p_budget_key FOR UPDATE;
  IF NOT FOUND OR ctl.status = 'paused' THEN RETURN; END IF;
  conc := GREATEST(1, COALESCE(NULLIF(ctl.details->>'concurrency','')::integer, 1));
  balance := NULLIF(ctl.details->'balance'->>'credits','')::numeric;
  -- Verrou expiré : l'appel fournisseur a pu partir et être facturé sans que sa réponse soit enregistrée. Résultat incertain :
  -- la tâche n'est jamais relancée à l'aveugle dans ce cycle ; le cycle suivant en crée une nouvelle.
  UPDATE public.price_collection_tasks
     SET status = 'uncertain', outcome = 'result_unknown', last_error = 'lease_expired', lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE provider = p_provider AND status = 'running' AND lease_expires_at < now();
  SELECT count(*), COALESCE(sum(cost), 0) INTO running, reserved FROM public.price_collection_tasks WHERE provider = p_provider AND status = 'running';
  FOR t IN SELECT * FROM public.price_collection_tasks
            WHERE provider = p_provider AND cycle = p_cycle AND status IN ('queued','retry','blocked_budget') AND run_after <= now()
            ORDER BY created_at, id FOR UPDATE SKIP LOCKED LOOP
    EXIT WHEN n >= GREATEST(1, p_limit) OR running >= conc;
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
END $$;


--
-- Name: jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    receipt_id uuid,
    user_id uuid,
    status text DEFAULT 'queued'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    run_after timestamp with time zone DEFAULT now() NOT NULL,
    deadline_at timestamp with time zone DEFAULT (now() + '24:00:00'::interval) NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    checkpoint text DEFAULT 'received'::text NOT NULL,
    idempotency_key text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    metrics jsonb DEFAULT '{}'::jsonb NOT NULL,
    next_action text
);


--
-- Name: claim_price_jobs(text, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_price_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer) RETURNS SETOF public.jobs
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH candidates AS (
    SELECT id
    FROM public.jobs
    WHERE kind = 'price_collect'
      AND status IN ('blocked', 'retry', 'running')
      AND run_after <= now()
      AND deadline_at > now()
      AND (status <> 'running' OR lease_expires_at < now())
    ORDER BY priority DESC, run_after, created_at
    FOR UPDATE SKIP LOCKED
    LIMIT greatest(1, least(p_batch_size, 10))
  ), claimed AS (
    UPDATE public.jobs AS j
    SET status = 'running',
        attempts = j.attempts + 1,
        lease_owner = p_worker,
        lease_expires_at = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 600))),
        started_at = coalesce(j.started_at, now()),
        completed_at = null,
        updated_at = now()
    FROM candidates AS c
    WHERE j.id = c.id
    RETURNING j.*
  )
  SELECT * FROM claimed;
$$;


--
-- Name: claim_receipt_jobs(text, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_receipt_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer) RETURNS SETOF public.jobs
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE maxc integer; busy integer; lim integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('dealscan_receipt_claim'));
  -- Une tâche interrompue à chaque tentative s'arrête au lieu de boucler.
  WITH dead AS (
    UPDATE public.jobs SET status = 'dead_letter',
      last_error = 'Traitement interrompu à chaque tentative',
      lease_owner = NULL, lease_expires_at = NULL, next_action = NULL, updated_at = now()
    WHERE kind = 'receipt_ocr' AND status = 'running'
      AND lease_expires_at < now() AND attempts >= max_attempts
    RETURNING receipt_id
  )
  UPDATE public.receipts r SET status = 'failed' FROM dead d WHERE r.id = d.receipt_id;

  SELECT greatest(1, least(coalesce((details->>'max_concurrency')::integer, 2), 20)) INTO maxc
    FROM public.engine_controls WHERE engine_key = 'receipt_worker';
  SELECT count(*) INTO busy FROM public.jobs
   WHERE kind = 'receipt_ocr' AND status = 'running' AND lease_expires_at >= now();
  lim := least(greatest(1, least(p_batch_size, 10)), coalesce(maxc, 2) - busy);
  IF lim <= 0 THEN RETURN; END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT id FROM public.jobs
    WHERE kind = 'receipt_ocr'
      AND status IN ('queued', 'retry', 'running')
      AND run_after <= now()
      AND deadline_at > now()
      AND attempts < max_attempts
      AND (status <> 'running' OR lease_expires_at < now())
    ORDER BY priority DESC, run_after, created_at
    FOR UPDATE SKIP LOCKED
    LIMIT lim
  )
  UPDATE public.jobs AS j
  SET status = 'running',
      attempts = j.attempts + 1,
      lease_owner = p_worker,
      lease_expires_at = now() + make_interval(secs => greatest(30, least(p_lease_seconds, 600))),
      started_at = coalesce(j.started_at, now()),
      completed_at = NULL,
      updated_at = now()
  FROM candidates AS c
  WHERE j.id = c.id
  RETURNING j.*;
END $$;


--
-- Name: dealscan_pe_admission_snapshot(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.dealscan_pe_admission_snapshot(p_user_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
WITH plan AS MATERIALIZED (
 SELECT e.watch_id,e.context_id,e.deadline FROM public.monitoring_authorized_plan(p_user_id) e
 WHERE p_user_id IS NOT NULL
), rows AS (
 SELECT e.watch_id,e.context_id,e.deadline,w.user_id,w.receipt_id,w.receipt_item_id,
 w.status,w.purchase_date,w.paid_unit_price::text AS paid_unit_price,i.quantity::text AS quantity,
 c.country,c.currency,c.product_id,c.merchant_id,c.variant_key,c.zone_key,c.channel,c.seller,c.context_key,m.official_domain
 FROM plan e JOIN public.price_watches w ON w.id=e.watch_id AND w.user_id=p_user_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.user_id=w.user_id AND i.receipt_id=w.receipt_id
 JOIN public.price_contexts c ON c.id=e.context_id AND c.id=w.price_context_id AND c.id=i.price_context_id
 JOIN public.merchants m ON m.id=c.merchant_id WHERE c.is_complete
)
SELECT jsonb_build_object('plan',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.watch_id) FROM plan p),'[]'::jsonb),
 'rows',coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.watch_id) FROM rows r),'[]'::jsonb),
 'today',(statement_timestamp() AT TIME ZONE 'UTC')::date,
 'complete',p_user_id IS NOT NULL AND (SELECT count(*) FROM plan)=(SELECT count(*) FROM rows),
 'dispatch_allowed',false);
$$;


--
-- Name: dealscan_pe_budget_snapshot(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.dealscan_pe_budget_snapshot(p_user_id uuid) RETURNS TABLE(watch_id uuid, cap_microcad bigint, used_microcad bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
 SELECT b.watch_id,b.cap_microcad,b.used_microcad
 FROM public.monitoring_authorized_plan(p_user_id) e
 JOIN dealscan_pe_shadow.watch_budget b ON b.watch_id=e.watch_id
 WHERE p_user_id IS NOT NULL;
$$;


--
-- Name: handle_new_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  insert into public.profiles(id, display_name) values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email,'@',1)));
  insert into public.user_roles(user_id, role) values (new.id, 'user');
  return new;
end $$;


--
-- Name: has_role(uuid, public.app_role); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$ SELECT (_user_id = auth.uid() OR auth.role() = 'service_role' OR EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = auth.uid() AND role = 'admin')) AND EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;


--
-- Name: monitoring_authorized_plan(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.monitoring_authorized_plan(p_user_id uuid) RETURNS TABLE(watch_id uuid, context_id uuid, deadline date)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
 SELECT e.watch_id,e.context_id,e.deadline FROM public.monitoring_eligible_candidates(p_user_id) e
 JOIN public.monitoring_authorizations m ON m.watch_id=e.watch_id AND m.user_id=p_user_id
 AND m.watch_key=e.watch_key AND m.context_id=e.context_id AND m.deadline=e.deadline AND m.revoked_at IS NULL
$$;


--
-- Name: monitoring_eligible_candidates(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.monitoring_eligible_candidates(p_user_id uuid) RETURNS TABLE(watch_id uuid, receipt_id uuid, item_id uuid, watch_key text, context_id uuid, deadline date)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
 SELECT w.id,r.id,i.id,w.watch_key,c.id,public.price_watch_deadline(r.merchant_id,w.purchase_date,c.channel)
 FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 JOIN public.price_contexts c ON c.id=w.price_context_id AND c.id=i.price_context_id AND c.product_id=i.product_id
 WHERE w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 AND r.status='completed' AND coalesce(r.duplicate_status,'') NOT IN ('certain','probable')
 AND a.is_current AND i.line_kind='product' AND i.identification_status='confirmed' AND w.identity_confirmed
 AND c.is_complete AND c.merchant_id=r.merchant_id AND c.currency=r.currency
 AND w.paid_unit_price>0 AND w.purchase_date<=(now() AT TIME ZONE 'UTC')::date
 AND public.price_watch_deadline(r.merchant_id,w.purchase_date,c.channel)>=(now() AT TIME ZONE 'UTC')::date
$$;


--
-- Name: monitoring_pilot_state(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.monitoring_pilot_state(p_user_id uuid, p_receipt_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE s jsonb; candidates jsonb;
BEGIN
 s:=public.monitoring_pilot_state_v12(p_user_id,p_receipt_id);
 SELECT coalesce(jsonb_agg(j.value || jsonb_build_object(
 'selectable', (j.value->>'selectable')::boolean AND NOT EXISTS(SELECT 1 FROM public.monitoring_authorizations m WHERE m.user_id=p_user_id AND m.watch_id=(j.value->>'watchId')::uuid AND m.revoked_at IS NOT NULL) AND EXISTS(SELECT 1 FROM public.monitoring_eligible_candidates(p_user_id) e WHERE e.watch_id=(j.value->>'watchId')::uuid),
 'authorized', EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(p_user_id) p WHERE p.watch_id=(j.value->>'watchId')::uuid)
 ) ORDER BY j.ordinality),'[]'::jsonb) INTO candidates
 FROM jsonb_array_elements(s->'candidates') WITH ORDINALITY j(value,ordinality);
 RETURN s || jsonb_build_object('candidates',candidates);
END $$;


--
-- Name: monitoring_pilot_state_v12(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.monitoring_pilot_state_v12(p_user_id uuid, p_receipt_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE p public.monitoring_quota_periods%ROWTYPE; n integer; stamp timestamptz; candidates jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.receipts WHERE id=p_receipt_id AND user_id=p_user_id) THEN
   RAISE EXCEPTION 'receipt_not_found'; END IF;
 stamp := clock_timestamp();
 SELECT count(*) INTO n FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp;
 IF n=1 THEN SELECT * INTO p FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('itemId',i.id,'watchId',w.id,
   'selectable',coalesce(r.status='completed' AND coalesce(r.duplicate_status,'') NOT IN ('certain','probable')
   AND i.identification_status='confirmed' AND w.identity_confirmed AND w.paid_unit_price>0
   AND w.purchase_date<=(stamp AT TIME ZONE 'UTC')::date
   AND public.price_watch_deadline(r.merchant_id,w.purchase_date,NULL)>=(stamp AT TIME ZONE 'UTC')::date,false),
   'reserved',EXISTS(SELECT 1 FROM public.monitoring_quota_reservations q WHERE q.user_id=p_user_id AND q.watch_key=w.watch_key)) ORDER BY i.line_number), '[]'::jsonb)
 INTO candidates
 FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 WHERE w.receipt_id=p_receipt_id AND w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 AND a.is_current AND i.line_kind='product';
 RETURN jsonb_build_object('remaining',CASE WHEN n=1 THEN p.granted-p.used END,'granted',CASE WHEN n=1 THEN p.granted END,'candidates',candidates);
END $$;


--
-- Name: ocr_expense_month_summary(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ocr_expense_month_summary(p_month text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE start_at timestamptz; end_at timestamptz; result jsonb;
BEGIN
  IF p_month IS NULL OR p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN RAISE EXCEPTION 'invalid month'; END IF;
  start_at := (p_month || '-01T00:00:00Z')::timestamptz;
  end_at := ((start_at AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';
  SELECT jsonb_build_object('reserved',count(*),'completed',count(completed_at),
    'unresolved',count(*) FILTER (WHERE completed_at IS NULL),
    'unknownBilling',count(*) FILTER (WHERE billing_status='unknown'),
    'confirmedCad',sum(amount_cad) FILTER (WHERE billing_status='confirmed'),
    'estimatedCad',sum(amount_cad) FILTER (WHERE billing_status='estimated'),
    'inputTokens',sum(input_tokens),'outputTokens',sum(output_tokens),
    'missingUsage',count(*) FILTER (WHERE input_tokens IS NULL OR output_tokens IS NULL)) INTO result
  FROM public.ocr_expense_ledger WHERE reserved_at >= start_at AND reserved_at < end_at;
  RETURN result;
END;
$_$;


--
-- Name: ocr_reservation_budget_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ocr_reservation_budget_status() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE cap integer; used bigint; day_start timestamptz; day_end timestamptz; alert text;
BEGIN
  SELECT daily_limit INTO cap FROM public.ocr_reservation_budget WHERE singleton;
  IF NOT FOUND THEN RAISE EXCEPTION 'OCR reservation budget missing'; END IF;
  day_start := date_trunc('day', statement_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  day_end := day_start + interval '24 hours';
  SELECT COALESCE((SELECT c.used FROM public.ocr_reservation_daily_count c WHERE c.day_utc = (day_start AT TIME ZONE 'UTC')::date), 0) INTO used;
  alert := CASE WHEN cap IS NULL THEN 'disabled' WHEN used >= cap THEN 'blocked'
    WHEN used::numeric >= cap::numeric * 0.90 THEN 'risk'
    WHEN used::numeric >= cap::numeric * 0.75 THEN 'watch' ELSE 'ok' END;
  RETURN jsonb_build_object('dailyLimit', cap, 'used', used, 'alert', alert, 'resetAt', day_end);
END;
$$;


--
-- Name: on_price_observation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.on_price_observation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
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


--
-- Name: on_receipt_job_enqueued(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.on_receipt_job_enqueued() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  BEGIN
    PERFORM public.wake_receipt_worker();
  EXCEPTION WHEN OTHERS THEN
    -- L'enregistrement du ticket ne doit jamais échouer: la reprise chaque minute rattrape ce réveil.
    RAISE WARNING 'receipt wake failed: %', SQLERRM;
  END;
  RETURN NEW;
END $$;


--
-- Name: plan_price_watch(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.plan_price_watch(p_cycle date DEFAULT CURRENT_DATE) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE c record; fresh integer; known integer; created integer:=0; reused integer:=0; comparisons integer:=0; added integer; started timestamptz:=clock_timestamp();
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('dealscan_price_watch'));
 UPDATE price_watches w SET purchase_date=w.purchase_date FROM receipts r WHERE r.id=w.receipt_id;
 UPDATE price_watches SET status='expired' WHERE status='watching' AND watch_until<p_cycle;
 UPDATE jobs SET status='expired',next_action='cycle_expired',updated_at=now()
 WHERE kind='price_collect' AND status='blocked' AND deadline_at<=p_cycle::timestamptz;
 FOR c IN SELECT pc.id,pc.product_id,pc.currency,m.official_domain,count(*) AS purchases
 FROM price_watches w JOIN price_contexts pc ON pc.id=w.price_context_id
 JOIN merchants m ON m.id=pc.merchant_id
 WHERE w.status='watching' AND w.identity_confirmed AND pc.is_complete
 AND w.purchase_date<=p_cycle AND w.watch_until>=p_cycle GROUP BY pc.id,pc.product_id,pc.currency,m.official_domain LOOP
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
 'merchant_domain',c.official_domain,'knowledge_reused',known,'provider',NULL,'external_calls',0,'ai_calls',0,'cost_usd',0,'outcome','blocked_rights'))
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


--
-- Name: price_radar_context(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.price_radar_context(p_context uuid, p_cycle date DEFAULT CURRENT_DATE) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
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


--
-- Name: price_watch_deadline(uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.price_watch_deadline(p_merchant uuid, p_purchase date, p_channel text) RETURNS date
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $_$
 -- Le canal est une information complémentaire, jamais une condition: il est vérifié à l'évaluation de l'opportunité.
 SELECT CASE WHEN data->>'post_purchase'='true' AND data->>'start'='purchase'
 AND jsonb_typeof(data->'days')='number' AND (data->>'days') ~ '^[0-9]+$'
 AND (data->>'days')::numeric BETWEEN 1 AND 3650
 THEN p_purchase + (data->>'days')::integer END
 FROM policies WHERE merchant_id=p_merchant AND is_active
 ORDER BY version DESC, review_date DESC NULLS LAST, id LIMIT 1
$_$;


--
-- Name: price_watch_skip_fees(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.price_watch_skip_fees() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.receipt_items i WHERE i.id = NEW.receipt_item_id AND i.line_kind = 'fee') THEN
    NEW.status := 'not_monitored';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: receipt_item_fee_stops_watch(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.receipt_item_fee_stops_watch() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.line_kind = 'fee' THEN
    UPDATE public.price_watches SET status = 'not_monitored' WHERE receipt_item_id = NEW.id AND status <> 'not_monitored';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: receipt_session_active(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.receipt_session_active() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$ SELECT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id::text = (auth.jwt()->>'session_id') AND s.user_id = auth.uid() AND (s.not_after IS NULL OR s.not_after > now())) $$;


--
-- Name: reserve_monitoring_selection(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reserve_monitoring_selection(p_user_id uuid, p_watch_ids uuid[]) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE p public.monitoring_quota_periods%ROWTYPE; n integer; candidates integer; fresh integer; stamp timestamptz;
BEGIN
 IF p_user_id IS NULL OR p_watch_ids IS NULL OR cardinality(p_watch_ids) NOT BETWEEN 1 AND 200 OR array_position(p_watch_ids,NULL) IS NOT NULL THEN
   RAISE EXCEPTION 'invalid_selection'; END IF;
 -- Serialize across periods and repeated requests by same user.
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 2711));
 stamp := clock_timestamp();
 SELECT count(*) INTO n FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp;
 IF n<>1 THEN RAISE EXCEPTION 'missing_or_overlapping_quota'; END IF;
 SELECT * INTO STRICT p FROM public.monitoring_quota_periods WHERE user_id=p_user_id AND starts_at<=stamp AND ends_at>stamp FOR UPDATE;
 SELECT count(DISTINCT id) INTO n FROM unnest(p_watch_ids) AS t(id);
 -- Lock the selected watch, receipt and current line; no other user's rows are eligible.
 PERFORM w.id FROM public.price_watches w JOIN public.receipts r ON r.id=w.receipt_id
 JOIN public.receipt_items i ON i.id=w.receipt_item_id AND i.receipt_id=r.id
 JOIN public.receipt_analyses a ON a.id=i.analysis_id AND a.receipt_id=r.id
 WHERE w.id=ANY(p_watch_ids) AND w.user_id=p_user_id AND r.user_id=p_user_id AND i.user_id=p_user_id
 AND r.status='completed' AND coalesce(r.duplicate_status,'') NOT IN ('certain','probable')
 AND a.is_current AND i.line_kind='product' AND i.identification_status='confirmed' AND w.identity_confirmed
 AND w.paid_unit_price>0 AND w.purchase_date<= (stamp AT TIME ZONE 'UTC')::date
 AND public.price_watch_deadline(r.merchant_id,w.purchase_date,NULL)>= (stamp AT TIME ZONE 'UTC')::date
 ORDER BY w.id FOR UPDATE OF w,r,i,a;
 GET DIAGNOSTICS candidates=ROW_COUNT;
 IF candidates<>n THEN RAISE EXCEPTION 'selection_not_eligible'; END IF;
 SELECT count(*) INTO fresh FROM public.price_watches w WHERE w.id=ANY(p_watch_ids)
 AND NOT EXISTS (SELECT 1 FROM public.monitoring_quota_reservations q WHERE q.user_id=p_user_id AND q.watch_key=w.watch_key);
 IF fresh>p.granted-p.used THEN RAISE EXCEPTION 'insufficient_quota'; END IF;
 INSERT INTO public.monitoring_quota_reservations(user_id,watch_key,period_id)
 SELECT p_user_id,w.watch_key,p.id FROM public.price_watches w WHERE w.id=ANY(p_watch_ids)
 ON CONFLICT(user_id,watch_key) DO NOTHING;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n<>fresh THEN RAISE EXCEPTION 'reservation_conflict'; END IF;
 UPDATE public.monitoring_quota_periods SET used=used+n WHERE id=p.id;
 RETURN jsonb_build_object('reserved',n,'remaining',p.granted-p.used-n,'periodEndsAt',p.ends_at,'status','reserved_not_activated');
END $$;


--
-- Name: reserve_receipt_ocr_call(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reserve_receipt_ocr_call(p_job uuid, p_analysis uuid, p_worker text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE j public.jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM public.jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR j.kind <> 'receipt_ocr' OR j.status <> 'running'
     OR j.lease_owner IS DISTINCT FROM p_worker OR j.lease_expires_at IS NULL
     OR j.lease_expires_at <= clock_timestamp() THEN RETURN false; END IF;
  UPDATE public.receipt_analyses a
     SET metrics = a.metrics || jsonb_build_object('ocrReservation', jsonb_build_object(
       'jobId', p_job, 'workerId', p_worker, 'reservedAt', clock_timestamp(), 'billingStatus', 'unknown')),
       updated_at = clock_timestamp()
   WHERE a.id = p_analysis AND a.receipt_id = j.receipt_id AND a.user_id = j.user_id
     AND a.is_current AND NOT (a.metrics ? 'ocrReservation')
     AND a.extracted IS NULL AND a.raw_ocr_text IS NULL;
  RETURN FOUND;
END;
$$;


--
-- Name: revoke_monitoring_pilot(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.revoke_monitoring_pilot(p_user_id uuid, p_watch_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE t timestamptz;
BEGIN
 IF p_user_id IS NULL OR p_watch_id IS NULL THEN RAISE EXCEPTION 'invalid_selection'; END IF;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text,2711));
 SELECT revoked_at INTO t FROM public.monitoring_authorizations WHERE watch_id=p_watch_id AND user_id=p_user_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'authorization_not_found'; END IF;
 IF t IS NULL THEN
  UPDATE public.monitoring_authorizations SET revoked_at=pg_catalog.clock_timestamp() WHERE watch_id=p_watch_id AND user_id=p_user_id RETURNING revoked_at INTO t;
  INSERT INTO public.monitoring_revocation_audit VALUES(p_watch_id,p_user_id,t);
 END IF;
 RETURN pg_catalog.jsonb_build_object('status','revoked','revoked_at',t,'quota_debit',0,'dispatch_allowed',false);
END $$;


--
-- Name: set_price_watch_policy(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_price_watch_policy() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE d date;
BEGIN
 SELECT public.price_watch_deadline(r.merchant_id,NEW.purchase_date,c.channel) INTO d
 FROM public.receipts r LEFT JOIN public.price_contexts c ON c.id=NEW.price_context_id WHERE r.id=NEW.receipt_id;
 NEW.watch_until := coalesce(d,NEW.purchase_date);
 IF d IS NULL THEN NEW.status := 'policy_unknown';
 ELSIF d < (clock_timestamp() AT TIME ZONE 'UTC')::date THEN NEW.status := 'expired';
 ELSE NEW.status := 'not_monitored'; END IF;
 -- Pilot never activates a live watch. Reservations are independent of watch status.
 RETURN NEW;
END $$;


--
-- Name: wake_bluecart_pilot(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.wake_bluecart_pilot() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE wake_url text; tok uuid;
BEGIN
  SELECT details->>'wake_url' INTO wake_url FROM public.engine_controls WHERE engine_key = 'receipt_worker';
  IF wake_url IS NULL THEN RETURN 0; END IF;
  INSERT INTO public.job_wakeups DEFAULT VALUES RETURNING token INTO tok;
  PERFORM net.http_post(
    url := wake_url,
    body := jsonb_build_object('token', tok, 'task', 'bluecart_pilot'),
    headers := '{"Content-Type":"application/json"}'::jsonb,
    timeout_milliseconds := 120000
  );
  RETURN 1;
END $$;


--
-- Name: wake_receipt_worker(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.wake_receipt_worker() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE ctl record; maxc integer; busy integer; pending integer; n integer; tok uuid; wake_url text;
BEGIN
  SELECT * INTO ctl FROM public.engine_controls WHERE engine_key = 'receipt_worker';
  IF NOT FOUND OR ctl.status <> 'active' THEN RETURN 0; END IF;
  wake_url := ctl.details->>'wake_url';
  IF wake_url IS NULL THEN RETURN 0; END IF;
  maxc := greatest(1, least(coalesce((ctl.details->>'max_concurrency')::integer, 2), 20));
  SELECT count(*) INTO busy FROM public.jobs
   WHERE kind = 'receipt_ocr' AND status = 'running' AND lease_expires_at >= now();
  SELECT count(*) INTO pending FROM public.jobs
   WHERE kind = 'receipt_ocr' AND status IN ('queued','retry','running')
     AND run_after <= now() AND deadline_at > now() AND attempts < max_attempts
     AND (status <> 'running' OR lease_expires_at < now());
  n := least(pending, maxc - busy);
  IF n <= 0 THEN RETURN 0; END IF;
  DELETE FROM public.job_wakeups WHERE created_at < now() - interval '1 hour';
  FOR i IN 1..n LOOP
    INSERT INTO public.job_wakeups DEFAULT VALUES RETURNING token INTO tok;
    PERFORM net.http_post(
      url := wake_url,
      body := jsonb_build_object('token', tok),
      headers := '{"Content-Type":"application/json"}'::jsonb,
      timeout_milliseconds := 240000
    );
  END LOOP;
  RETURN n;
END $$;


--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    entity text NOT NULL,
    entity_id text,
    details jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: eligibility_assessments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.eligibility_assessments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    watch_id uuid NOT NULL,
    verification_id uuid NOT NULL,
    policy_id uuid,
    status text NOT NULL,
    reasons jsonb DEFAULT '[]'::jsonb NOT NULL,
    potential_amount numeric DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT eligibility_assessments_potential_amount_check CHECK ((potential_amount >= (0)::numeric)),
    CONSTRAINT eligibility_assessments_status_check CHECK ((status = ANY (ARRAY['eligible'::text, 'to_confirm'::text, 'not_eligible'::text, 'policy_unknown'::text])))
);


--
-- Name: engine_controls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.engine_controls (
    engine_key text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    pause_reason text,
    paused_until timestamp with time zone,
    consecutive_failures integer DEFAULT 0 NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone
);


--
-- Name: job_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    job_id uuid NOT NULL,
    receipt_id uuid,
    user_id uuid NOT NULL,
    event text NOT NULL,
    checkpoint text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    duration_ms integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: job_wakeups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.job_wakeups (
    token uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: merchants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.merchants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    country text DEFAULT 'CA'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_launch boolean DEFAULT false NOT NULL,
    official_domain text
);


--
-- Name: monitoring_authorizations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monitoring_authorizations (
    watch_id uuid NOT NULL,
    user_id uuid NOT NULL,
    watch_key text NOT NULL,
    context_id uuid NOT NULL,
    authorized_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    deadline date NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT monitoring_revocation_after_authorization CHECK (((revoked_at IS NULL) OR (revoked_at >= authorized_at)))
);


--
-- Name: monitoring_quota_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monitoring_quota_periods (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    granted integer NOT NULL,
    used integer DEFAULT 0 NOT NULL,
    CONSTRAINT monitoring_quota_periods_check CHECK ((ends_at > starts_at)),
    CONSTRAINT monitoring_quota_periods_check1 CHECK (((used >= 0) AND (used <= granted))),
    CONSTRAINT monitoring_quota_periods_granted_check CHECK (((granted >= 0) AND (granted <= 100000)))
);


--
-- Name: monitoring_quota_reservations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monitoring_quota_reservations (
    user_id uuid NOT NULL,
    watch_key text NOT NULL,
    period_id uuid NOT NULL,
    reserved_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);


--
-- Name: monitoring_revocation_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.monitoring_revocation_audit (
    watch_id uuid NOT NULL,
    user_id uuid NOT NULL,
    revoked_at timestamp with time zone NOT NULL
);


--
-- Name: notifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    opportunity_id uuid,
    receipt_id uuid,
    dedupe_key text NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    push_status text DEFAULT 'not_configured'::text NOT NULL
);


--
-- Name: ocr_expense_ledger; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ocr_expense_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    reserved_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    completed_at timestamp with time zone,
    provider text DEFAULT 'Lovable IA'::text NOT NULL,
    model text,
    input_tokens bigint,
    output_tokens bigint,
    total_tokens bigint,
    billing_status text DEFAULT 'unknown'::text NOT NULL,
    amount_cad numeric(20,8),
    CONSTRAINT ocr_expense_ledger_amount_cad_check CHECK ((amount_cad >= (0)::numeric)),
    CONSTRAINT ocr_expense_ledger_billing_status_check CHECK ((billing_status = ANY (ARRAY['unknown'::text, 'estimated'::text, 'confirmed'::text]))),
    CONSTRAINT ocr_expense_ledger_check CHECK (((billing_status = 'unknown'::text) = (amount_cad IS NULL))),
    CONSTRAINT ocr_expense_ledger_input_tokens_check CHECK ((input_tokens >= 0)),
    CONSTRAINT ocr_expense_ledger_output_tokens_check CHECK ((output_tokens >= 0)),
    CONSTRAINT ocr_expense_ledger_total_tokens_check CHECK ((total_tokens >= 0))
);


--
-- Name: ocr_reservation_budget; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ocr_reservation_budget (
    singleton boolean DEFAULT true NOT NULL,
    daily_limit integer,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT ocr_reservation_budget_daily_limit_check CHECK ((daily_limit >= 0)),
    CONSTRAINT ocr_reservation_budget_singleton_check CHECK (singleton)
);


--
-- Name: ocr_reservation_daily_count; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ocr_reservation_daily_count (
    day_utc date NOT NULL,
    used bigint NOT NULL,
    CONSTRAINT ocr_reservation_daily_count_used_check CHECK ((used >= 0))
);


--
-- Name: policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.policies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    external_id text NOT NULL,
    merchant_id uuid NOT NULL,
    country text NOT NULL,
    currency text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    review_date date,
    data jsonb NOT NULL,
    policy_status text NOT NULL,
    automatic_eligibility_enabled boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: policy_imports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.policy_imports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    library_version text,
    country text,
    status text DEFAULT 'staging'::text NOT NULL,
    payload jsonb NOT NULL,
    report jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: price_contexts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.price_contexts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    context_key text NOT NULL,
    merchant_id uuid NOT NULL,
    product_id uuid NOT NULL,
    variant_key text DEFAULT ''::text NOT NULL,
    country text NOT NULL,
    currency text NOT NULL,
    seller text DEFAULT 'merchant'::text NOT NULL,
    zone_key text DEFAULT 'unknown'::text NOT NULL,
    channel text DEFAULT 'in_store'::text NOT NULL,
    is_complete boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: price_observations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.price_observations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    observation_key text NOT NULL,
    price_context_id uuid,
    product_alias_id uuid,
    merchant_id uuid NOT NULL,
    kind text NOT NULL,
    source text NOT NULL,
    reliability text DEFAULT 'historical_signal'::text NOT NULL,
    license text DEFAULT 'dealscan_proprietary'::text NOT NULL,
    usage_rights text DEFAULT 'internal_signal_only'::text NOT NULL,
    identity_confirmed boolean DEFAULT false NOT NULL,
    observed_on date NOT NULL,
    unit_price numeric NOT NULL,
    currency text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    evidence jsonb,
    CONSTRAINT price_observations_kind_check CHECK ((kind = ANY (ARRAY['paid'::text, 'advertised'::text, 'verified'::text])))
);


--
-- Name: price_signals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.price_signals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    watch_id uuid NOT NULL,
    observation_id uuid NOT NULL,
    price_context_id uuid NOT NULL,
    paid_unit_price numeric NOT NULL,
    observed_unit_price numeric NOT NULL,
    difference numeric NOT NULL,
    nature text DEFAULT 'historical_ticket_signal'::text NOT NULL,
    status text DEFAULT 'to_verify'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: price_verifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.price_verifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    observation_id uuid NOT NULL,
    price_context_id uuid,
    passed boolean NOT NULL,
    checks jsonb DEFAULT '{}'::jsonb NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    verified_unit_price numeric,
    verified_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: price_watches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.price_watches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    watch_key text NOT NULL,
    price_context_id uuid,
    product_alias_id uuid,
    receipt_item_id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    user_id uuid NOT NULL,
    identity_confirmed boolean DEFAULT false NOT NULL,
    purchase_date date NOT NULL,
    paid_unit_price numeric NOT NULL,
    watch_until date NOT NULL,
    status text DEFAULT 'watching'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: product_aliases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_aliases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    merchant_id uuid NOT NULL,
    receipt_code text NOT NULL,
    code_kind text NOT NULL,
    gtin text,
    product_id uuid,
    status text NOT NULL,
    descriptions text[] DEFAULT '{}'::text[] NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    source text,
    version integer DEFAULT 1 NOT NULL,
    times_reused integer DEFAULT 0 NOT NULL,
    last_used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    origin text DEFAULT 'dealscan_proprietary'::text NOT NULL
);


--
-- Name: product_source_lookups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_source_lookups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    source text NOT NULL,
    gtin text NOT NULL,
    found boolean NOT NULL,
    payload jsonb,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    license text
);


--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    gtin text NOT NULL,
    name text,
    brand text,
    quantity_label text,
    categories text,
    source text NOT NULL,
    source_url text,
    license text NOT NULL,
    data jsonb DEFAULT '{}'::jsonb NOT NULL,
    validation_status text DEFAULT 'validated'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    origin text DEFAULT 'external_odbl'::text NOT NULL,
    license_obligations text DEFAULT 'ODbL-1.0 : attribution obligatoire; toute base dérivée diffusée publiquement doit être partagée sous ODbL.'::text NOT NULL
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    display_name text,
    country text DEFAULT 'CA'::text NOT NULL,
    region text,
    language text DEFAULT 'fr'::text NOT NULL,
    currency text DEFAULT 'CAD'::text NOT NULL,
    timezone text DEFAULT 'America/Toronto'::text NOT NULL,
    notifications_enabled boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: receipt_analyses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.receipt_analyses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    receipt_id uuid NOT NULL,
    user_id uuid NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    is_current boolean DEFAULT true NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    checkpoint text DEFAULT 'received'::text NOT NULL,
    provider text,
    model text,
    raw_ocr_text text,
    extracted jsonb,
    normalized jsonb,
    reconciliation jsonb,
    metrics jsonb DEFAULT '{}'::jsonb NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: receipt_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.receipt_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    analysis_id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    user_id uuid NOT NULL,
    line_number integer NOT NULL,
    line_kind text NOT NULL,
    raw_description text NOT NULL,
    normalized_description text NOT NULL,
    merchant_reference text,
    upc text,
    ean text,
    sku text,
    quantity numeric,
    unit_price numeric,
    total_price numeric,
    status text DEFAULT 'extracted'::text NOT NULL,
    extraction_issues jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    original_values jsonb,
    corrected_at timestamp with time zone,
    product_alias_id uuid,
    product_id uuid,
    price_context_id uuid,
    identification_status text DEFAULT 'pending'::text NOT NULL,
    identification jsonb
);


--
-- Name: receipt_knowledge; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.receipt_knowledge (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    knowledge_type text NOT NULL,
    scope_key text NOT NULL,
    country text,
    content jsonb NOT NULL,
    validation_status text DEFAULT 'provisional'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    times_reused integer DEFAULT 0 NOT NULL,
    last_used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: receipts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    file_hash text NOT NULL,
    storage_path text NOT NULL,
    mime_type text NOT NULL,
    file_size integer NOT NULL,
    source text DEFAULT 'upload'::text NOT NULL,
    status text DEFAULT 'pending_analysis'::text NOT NULL,
    merchant_id uuid,
    purchase_date date,
    total_amount numeric(12,2),
    currency text DEFAULT 'CAD'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    business_fingerprint text,
    duplicate_of_id uuid,
    duplicate_status text DEFAULT 'none'::text NOT NULL,
    duplicate_reasons jsonb DEFAULT '[]'::jsonb NOT NULL,
    analysis_version integer DEFAULT 0 NOT NULL,
    normalized_data jsonb,
    ocr_completed_at timestamp with time zone,
    original_purchase_date date,
    corrected_at timestamp with time zone
);


--
-- Name: refund_claims; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refund_claims (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    watch_id uuid NOT NULL,
    assessment_id uuid NOT NULL,
    user_id uuid NOT NULL,
    merchant_id uuid NOT NULL,
    status text DEFAULT 'eligible'::text NOT NULL,
    claimed_amount numeric NOT NULL,
    currency text DEFAULT 'CAD'::text NOT NULL,
    refusal_reason text,
    history jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT refund_claims_claimed_amount_check CHECK ((claimed_amount >= (0)::numeric)),
    CONSTRAINT refund_claims_status_check CHECK ((status = ANY (ARRAY['eligible'::text, 'prepared'::text, 'sent'::text, 'pending'::text, 'accepted'::text, 'refused'::text, 'partially_received'::text, 'fully_received'::text])))
);


--
-- Name: refund_opportunities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refund_opportunities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    watch_id uuid NOT NULL,
    user_id uuid NOT NULL,
    receipt_id uuid NOT NULL,
    receipt_item_id uuid NOT NULL,
    merchant_id uuid,
    policy_id uuid,
    status text DEFAULT 'to_confirm_in_store'::text NOT NULL,
    reasons jsonb DEFAULT '[]'::jsonb NOT NULL,
    paid_unit_price numeric NOT NULL,
    observed_unit_price numeric NOT NULL,
    quantity numeric,
    potential_amount numeric NOT NULL,
    currency text NOT NULL,
    claim_deadline date NOT NULL,
    evidence jsonb DEFAULT '{}'::jsonb NOT NULL,
    detected_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    history jsonb DEFAULT '[]'::jsonb NOT NULL,
    received_amount numeric,
    received_at timestamp with time zone,
    CONSTRAINT refund_opportunities_received_amount_check CHECK (((received_amount IS NULL) OR (received_amount > (0)::numeric)))
);


--
-- Name: refund_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.refund_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    claim_id uuid NOT NULL,
    user_id uuid NOT NULL,
    payment_ref text NOT NULL,
    amount numeric NOT NULL,
    paid_by text DEFAULT 'merchant_to_customer'::text NOT NULL,
    confirmed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT refund_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT refund_payments_paid_by_check CHECK ((paid_by = 'merchant_to_customer'::text))
);


--
-- Name: user_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    role public.app_role NOT NULL
);


--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- Name: eligibility_assessments eligibility_assessments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.eligibility_assessments
    ADD CONSTRAINT eligibility_assessments_pkey PRIMARY KEY (id);


--
-- Name: eligibility_assessments eligibility_assessments_watch_id_verification_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.eligibility_assessments
    ADD CONSTRAINT eligibility_assessments_watch_id_verification_id_key UNIQUE (watch_id, verification_id);


--
-- Name: engine_controls engine_controls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.engine_controls
    ADD CONSTRAINT engine_controls_pkey PRIMARY KEY (engine_key);


--
-- Name: job_events job_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_events
    ADD CONSTRAINT job_events_pkey PRIMARY KEY (id);


--
-- Name: job_wakeups job_wakeups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_wakeups
    ADD CONSTRAINT job_wakeups_pkey PRIMARY KEY (token);


--
-- Name: jobs jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);


--
-- Name: merchants merchants_name_country_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchants
    ADD CONSTRAINT merchants_name_country_key UNIQUE (name, country);


--
-- Name: merchants merchants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.merchants
    ADD CONSTRAINT merchants_pkey PRIMARY KEY (id);


--
-- Name: monitoring_authorizations monitoring_authorizations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_authorizations
    ADD CONSTRAINT monitoring_authorizations_pkey PRIMARY KEY (watch_id);


--
-- Name: monitoring_authorizations monitoring_authorizations_user_id_watch_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_authorizations
    ADD CONSTRAINT monitoring_authorizations_user_id_watch_key_key UNIQUE (user_id, watch_key);


--
-- Name: monitoring_quota_periods monitoring_quota_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_quota_periods
    ADD CONSTRAINT monitoring_quota_periods_pkey PRIMARY KEY (id);


--
-- Name: monitoring_quota_periods monitoring_quota_periods_user_id_starts_at_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_quota_periods
    ADD CONSTRAINT monitoring_quota_periods_user_id_starts_at_key UNIQUE (user_id, starts_at);


--
-- Name: monitoring_quota_reservations monitoring_quota_reservations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_quota_reservations
    ADD CONSTRAINT monitoring_quota_reservations_pkey PRIMARY KEY (user_id, watch_key);


--
-- Name: monitoring_revocation_audit monitoring_revocation_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_revocation_audit
    ADD CONSTRAINT monitoring_revocation_audit_pkey PRIMARY KEY (watch_id);


--
-- Name: notifications notifications_dedupe_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_dedupe_key_key UNIQUE (dedupe_key);


--
-- Name: notifications notifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_pkey PRIMARY KEY (id);


--
-- Name: ocr_expense_ledger ocr_expense_ledger_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ocr_expense_ledger
    ADD CONSTRAINT ocr_expense_ledger_pkey PRIMARY KEY (id);


--
-- Name: ocr_reservation_budget ocr_reservation_budget_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ocr_reservation_budget
    ADD CONSTRAINT ocr_reservation_budget_pkey PRIMARY KEY (singleton);


--
-- Name: ocr_reservation_daily_count ocr_reservation_daily_count_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ocr_reservation_daily_count
    ADD CONSTRAINT ocr_reservation_daily_count_pkey PRIMARY KEY (day_utc);


--
-- Name: policies policies_external_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.policies
    ADD CONSTRAINT policies_external_id_version_key UNIQUE (external_id, version);


--
-- Name: policies policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.policies
    ADD CONSTRAINT policies_pkey PRIMARY KEY (id);


--
-- Name: policy_imports policy_imports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.policy_imports
    ADD CONSTRAINT policy_imports_pkey PRIMARY KEY (id);


--
-- Name: price_collection_tasks price_collection_tasks_cycle_collection_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_collection_tasks
    ADD CONSTRAINT price_collection_tasks_cycle_collection_key_key UNIQUE (cycle, collection_key);


--
-- Name: price_collection_tasks price_collection_tasks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_collection_tasks
    ADD CONSTRAINT price_collection_tasks_pkey PRIMARY KEY (id);


--
-- Name: price_contexts price_contexts_context_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_contexts
    ADD CONSTRAINT price_contexts_context_key_key UNIQUE (context_key);


--
-- Name: price_contexts price_contexts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_contexts
    ADD CONSTRAINT price_contexts_pkey PRIMARY KEY (id);


--
-- Name: price_observations price_observations_observation_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_observation_key_key UNIQUE (observation_key);


--
-- Name: price_observations price_observations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_pkey PRIMARY KEY (id);


--
-- Name: price_signals price_signals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_signals
    ADD CONSTRAINT price_signals_pkey PRIMARY KEY (id);


--
-- Name: price_signals price_signals_watch_id_observation_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_signals
    ADD CONSTRAINT price_signals_watch_id_observation_id_key UNIQUE (watch_id, observation_id);


--
-- Name: price_verifications price_verifications_observation_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_verifications
    ADD CONSTRAINT price_verifications_observation_id_key UNIQUE (observation_id);


--
-- Name: price_verifications price_verifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_verifications
    ADD CONSTRAINT price_verifications_pkey PRIMARY KEY (id);


--
-- Name: price_watches price_watches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT price_watches_pkey PRIMARY KEY (id);


--
-- Name: price_watches price_watches_watch_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT price_watches_watch_key_key UNIQUE (watch_key);


--
-- Name: product_aliases product_aliases_merchant_id_receipt_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_aliases
    ADD CONSTRAINT product_aliases_merchant_id_receipt_code_key UNIQUE (merchant_id, receipt_code);


--
-- Name: product_aliases product_aliases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_aliases
    ADD CONSTRAINT product_aliases_pkey PRIMARY KEY (id);


--
-- Name: product_source_lookups product_source_lookups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_lookups
    ADD CONSTRAINT product_source_lookups_pkey PRIMARY KEY (id);


--
-- Name: product_source_lookups product_source_lookups_source_gtin_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_source_lookups
    ADD CONSTRAINT product_source_lookups_source_gtin_key UNIQUE (source, gtin);


--
-- Name: products products_gtin_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_gtin_key UNIQUE (gtin);


--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: receipt_analyses receipt_analyses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_analyses
    ADD CONSTRAINT receipt_analyses_pkey PRIMARY KEY (id);


--
-- Name: receipt_analyses receipt_analyses_receipt_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_analyses
    ADD CONSTRAINT receipt_analyses_receipt_id_version_key UNIQUE (receipt_id, version);


--
-- Name: receipt_items receipt_items_analysis_id_line_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_items
    ADD CONSTRAINT receipt_items_analysis_id_line_number_key UNIQUE (analysis_id, line_number);


--
-- Name: receipt_items receipt_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_items
    ADD CONSTRAINT receipt_items_pkey PRIMARY KEY (id);


--
-- Name: receipt_knowledge receipt_knowledge_knowledge_type_scope_key_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_knowledge
    ADD CONSTRAINT receipt_knowledge_knowledge_type_scope_key_version_key UNIQUE (knowledge_type, scope_key, version);


--
-- Name: receipt_knowledge receipt_knowledge_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_knowledge
    ADD CONSTRAINT receipt_knowledge_pkey PRIMARY KEY (id);


--
-- Name: receipts receipts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_pkey PRIMARY KEY (id);


--
-- Name: receipts receipts_user_id_file_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_user_id_file_hash_key UNIQUE (user_id, file_hash);


--
-- Name: refund_claims refund_claims_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_claims
    ADD CONSTRAINT refund_claims_pkey PRIMARY KEY (id);


--
-- Name: refund_claims refund_claims_watch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_claims
    ADD CONSTRAINT refund_claims_watch_id_key UNIQUE (watch_id);


--
-- Name: refund_opportunities refund_opportunities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_opportunities
    ADD CONSTRAINT refund_opportunities_pkey PRIMARY KEY (id);


--
-- Name: refund_opportunities refund_opportunities_watch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_opportunities
    ADD CONSTRAINT refund_opportunities_watch_id_key UNIQUE (watch_id);


--
-- Name: refund_payments refund_payments_claim_id_payment_ref_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_payments
    ADD CONSTRAINT refund_payments_claim_id_payment_ref_key UNIQUE (claim_id, payment_ref);


--
-- Name: refund_payments refund_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_payments
    ADD CONSTRAINT refund_payments_pkey PRIMARY KEY (id);


--
-- Name: user_roles user_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_pkey PRIMARY KEY (id);


--
-- Name: user_roles user_roles_user_id_role_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_user_id_role_key UNIQUE (user_id, role);


--
-- Name: eligibility_assessments_policy; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX eligibility_assessments_policy ON public.eligibility_assessments USING btree (policy_id);


--
-- Name: eligibility_assessments_verification; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX eligibility_assessments_verification ON public.eligibility_assessments USING btree (verification_id);


--
-- Name: job_events_job_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX job_events_job_idx ON public.job_events USING btree (job_id, created_at);


--
-- Name: job_events_receipt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX job_events_receipt_idx ON public.job_events USING btree (receipt_id, created_at);


--
-- Name: job_events_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX job_events_user_idx ON public.job_events USING btree (user_id, created_at DESC);


--
-- Name: jobs_idempotency_key_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX jobs_idempotency_key_idx ON public.jobs USING btree (idempotency_key);


--
-- Name: jobs_lease_expires_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX jobs_lease_expires_idx ON public.jobs USING btree (status, lease_expires_at);


--
-- Name: jobs_receipt_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX jobs_receipt_id_idx ON public.jobs USING btree (receipt_id);


--
-- Name: jobs_status_run_after_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX jobs_status_run_after_idx ON public.jobs USING btree (status, run_after);


--
-- Name: jobs_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX jobs_user_id_idx ON public.jobs USING btree (user_id);


--
-- Name: monitoring_quota_period_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX monitoring_quota_period_user_idx ON public.monitoring_quota_periods USING btree (user_id, starts_at, ends_at);


--
-- Name: notifications_opportunity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_opportunity_idx ON public.notifications USING btree (opportunity_id);


--
-- Name: notifications_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notifications_user_idx ON public.notifications USING btree (user_id, created_at DESC);


--
-- Name: ocr_expense_ledger_reserved_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ocr_expense_ledger_reserved_idx ON public.ocr_expense_ledger USING btree (reserved_at);


--
-- Name: policies_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX policies_merchant_id_idx ON public.policies USING btree (merchant_id);


--
-- Name: price_collection_tasks_claim_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_collection_tasks_claim_idx ON public.price_collection_tasks USING btree (provider, cycle, status, run_after);


--
-- Name: price_collection_tasks_result_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_collection_tasks_result_idx ON public.price_collection_tasks USING btree (gtin, completed_at DESC) WHERE (status = 'done'::text);


--
-- Name: price_contexts_merchant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_contexts_merchant_idx ON public.price_contexts USING btree (merchant_id);


--
-- Name: price_contexts_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_contexts_product_idx ON public.price_contexts USING btree (product_id);


--
-- Name: price_observations_alias_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_observations_alias_idx ON public.price_observations USING btree (product_alias_id);


--
-- Name: price_observations_context_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_observations_context_date_idx ON public.price_observations USING btree (price_context_id, observed_on);


--
-- Name: price_observations_ctx_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_observations_ctx_idx ON public.price_observations USING btree (price_context_id, observed_on DESC);


--
-- Name: price_observations_merchant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_observations_merchant_idx ON public.price_observations USING btree (merchant_id);


--
-- Name: price_signals_ctx_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_signals_ctx_idx ON public.price_signals USING btree (price_context_id);


--
-- Name: price_signals_obs_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_signals_obs_idx ON public.price_signals USING btree (observation_id);


--
-- Name: price_verifications_ctx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_verifications_ctx ON public.price_verifications USING btree (price_context_id) WHERE passed;


--
-- Name: price_watches_active_context_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_watches_active_context_idx ON public.price_watches USING btree (price_context_id, watch_until) WHERE (status = 'watching'::text);


--
-- Name: price_watches_alias_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_watches_alias_idx ON public.price_watches USING btree (product_alias_id);


--
-- Name: price_watches_ctx_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_watches_ctx_idx ON public.price_watches USING btree (price_context_id, watch_until);


--
-- Name: price_watches_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_watches_item_idx ON public.price_watches USING btree (receipt_item_id);


--
-- Name: price_watches_receipt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX price_watches_receipt_idx ON public.price_watches USING btree (receipt_id);


--
-- Name: product_aliases_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX product_aliases_product_idx ON public.product_aliases USING btree (product_id);


--
-- Name: receipt_analyses_current_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX receipt_analyses_current_idx ON public.receipt_analyses USING btree (receipt_id) WHERE is_current;


--
-- Name: receipt_analyses_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_analyses_user_idx ON public.receipt_analyses USING btree (user_id, created_at DESC);


--
-- Name: receipt_items_alias_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_items_alias_idx ON public.receipt_items USING btree (product_alias_id);


--
-- Name: receipt_items_context_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_items_context_idx ON public.receipt_items USING btree (price_context_id);


--
-- Name: receipt_items_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_items_product_idx ON public.receipt_items USING btree (product_id);


--
-- Name: receipt_items_receipt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_items_receipt_idx ON public.receipt_items USING btree (receipt_id, line_number);


--
-- Name: receipt_items_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_items_user_idx ON public.receipt_items USING btree (user_id, receipt_id);


--
-- Name: receipt_knowledge_lookup_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipt_knowledge_lookup_idx ON public.receipt_knowledge USING btree (knowledge_type, scope_key, validation_status, version DESC);


--
-- Name: receipts_duplicate_of_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipts_duplicate_of_idx ON public.receipts USING btree (duplicate_of_id);


--
-- Name: receipts_merchant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipts_merchant_id_idx ON public.receipts USING btree (merchant_id);


--
-- Name: receipts_user_business_fingerprint_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipts_user_business_fingerprint_idx ON public.receipts USING btree (user_id, business_fingerprint);


--
-- Name: receipts_user_id_created_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX receipts_user_id_created_at_idx ON public.receipts USING btree (user_id, created_at DESC);


--
-- Name: refund_claims_assessment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_claims_assessment ON public.refund_claims USING btree (assessment_id);


--
-- Name: refund_claims_merchant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_claims_merchant ON public.refund_claims USING btree (merchant_id);


--
-- Name: refund_claims_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_claims_user ON public.refund_claims USING btree (user_id, created_at DESC);


--
-- Name: refund_opportunities_merchant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_opportunities_merchant_idx ON public.refund_opportunities USING btree (merchant_id);


--
-- Name: refund_opportunities_policy_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_opportunities_policy_idx ON public.refund_opportunities USING btree (policy_id);


--
-- Name: refund_opportunities_receipt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_opportunities_receipt_idx ON public.refund_opportunities USING btree (receipt_id);


--
-- Name: refund_opportunities_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_opportunities_user_idx ON public.refund_opportunities USING btree (user_id);


--
-- Name: refund_payments_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX refund_payments_user ON public.refund_payments USING btree (user_id);


--
-- Name: receipt_analyses cap_ocr_reservation_before_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cap_ocr_reservation_before_update BEFORE UPDATE OF metrics ON public.receipt_analyses FOR EACH ROW EXECUTE FUNCTION public.cap_ocr_reservation();


--
-- Name: receipt_analyses capture_ocr_expense_before_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER capture_ocr_expense_before_update BEFORE UPDATE OF metrics ON public.receipt_analyses FOR EACH ROW EXECUTE FUNCTION public.capture_ocr_expense();


--
-- Name: price_observations price_observation_radar; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER price_observation_radar AFTER INSERT OR UPDATE ON public.price_observations FOR EACH ROW EXECUTE FUNCTION public.on_price_observation();


--
-- Name: price_watches price_watch_policy; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER price_watch_policy BEFORE INSERT OR UPDATE OF purchase_date, price_context_id, receipt_id ON public.price_watches FOR EACH ROW EXECUTE FUNCTION public.set_price_watch_policy();


--
-- Name: receipt_items receipt_item_fee_stops_watch; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER receipt_item_fee_stops_watch AFTER INSERT OR UPDATE OF line_kind ON public.receipt_items FOR EACH ROW EXECUTE FUNCTION public.receipt_item_fee_stops_watch();


--
-- Name: jobs receipt_job_enqueued; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER receipt_job_enqueued AFTER INSERT ON public.jobs FOR EACH ROW WHEN ((new.kind = 'receipt_ocr'::text)) EXECUTE FUNCTION public.on_receipt_job_enqueued();


--
-- Name: price_watches zz_price_watch_skip_fees; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER zz_price_watch_skip_fees BEFORE INSERT OR UPDATE ON public.price_watches FOR EACH ROW EXECUTE FUNCTION public.price_watch_skip_fees();


--
-- Name: eligibility_assessments eligibility_assessments_policy_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.eligibility_assessments
    ADD CONSTRAINT eligibility_assessments_policy_id_fkey FOREIGN KEY (policy_id) REFERENCES public.policies(id);


--
-- Name: eligibility_assessments eligibility_assessments_verification_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.eligibility_assessments
    ADD CONSTRAINT eligibility_assessments_verification_id_fkey FOREIGN KEY (verification_id) REFERENCES public.price_verifications(id) ON DELETE CASCADE;


--
-- Name: eligibility_assessments eligibility_assessments_watch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.eligibility_assessments
    ADD CONSTRAINT eligibility_assessments_watch_id_fkey FOREIGN KEY (watch_id) REFERENCES public.price_watches(id) ON DELETE CASCADE;


--
-- Name: job_events job_events_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_events
    ADD CONSTRAINT job_events_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.jobs(id) ON DELETE CASCADE;


--
-- Name: job_events job_events_receipt_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.job_events
    ADD CONSTRAINT job_events_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES public.receipts(id) ON DELETE CASCADE;


--
-- Name: jobs jobs_receipt_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES public.receipts(id) ON DELETE CASCADE;


--
-- Name: jobs jobs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.jobs
    ADD CONSTRAINT jobs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: monitoring_authorizations monitoring_authorizations_context_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_authorizations
    ADD CONSTRAINT monitoring_authorizations_context_id_fkey FOREIGN KEY (context_id) REFERENCES public.price_contexts(id);


--
-- Name: monitoring_authorizations monitoring_authorizations_user_id_watch_key_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_authorizations
    ADD CONSTRAINT monitoring_authorizations_user_id_watch_key_fkey FOREIGN KEY (user_id, watch_key) REFERENCES public.monitoring_quota_reservations(user_id, watch_key);


--
-- Name: monitoring_authorizations monitoring_authorizations_watch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_authorizations
    ADD CONSTRAINT monitoring_authorizations_watch_id_fkey FOREIGN KEY (watch_id) REFERENCES public.price_watches(id) ON DELETE CASCADE;


--
-- Name: monitoring_quota_reservations monitoring_quota_reservations_period_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.monitoring_quota_reservations
    ADD CONSTRAINT monitoring_quota_reservations_period_id_fkey FOREIGN KEY (period_id) REFERENCES public.monitoring_quota_periods(id);


--
-- Name: notifications notifications_opportunity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_opportunity_id_fkey FOREIGN KEY (opportunity_id) REFERENCES public.refund_opportunities(id) ON DELETE CASCADE;


--
-- Name: policies policies_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.policies
    ADD CONSTRAINT policies_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchants(id) ON DELETE CASCADE;


--
-- Name: price_contexts price_contexts_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_contexts
    ADD CONSTRAINT price_contexts_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchants(id);


--
-- Name: price_contexts price_contexts_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_contexts
    ADD CONSTRAINT price_contexts_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: price_observations price_observations_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchants(id);


--
-- Name: price_observations price_observations_price_context_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_price_context_id_fkey FOREIGN KEY (price_context_id) REFERENCES public.price_contexts(id);


--
-- Name: price_observations price_observations_product_alias_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_observations
    ADD CONSTRAINT price_observations_product_alias_id_fkey FOREIGN KEY (product_alias_id) REFERENCES public.product_aliases(id);


--
-- Name: price_signals price_signals_observation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_signals
    ADD CONSTRAINT price_signals_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES public.price_observations(id);


--
-- Name: price_signals price_signals_price_context_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_signals
    ADD CONSTRAINT price_signals_price_context_id_fkey FOREIGN KEY (price_context_id) REFERENCES public.price_contexts(id);


--
-- Name: price_signals price_signals_watch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_signals
    ADD CONSTRAINT price_signals_watch_id_fkey FOREIGN KEY (watch_id) REFERENCES public.price_watches(id) ON DELETE CASCADE;


--
-- Name: price_verifications price_verifications_observation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_verifications
    ADD CONSTRAINT price_verifications_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES public.price_observations(id) ON DELETE CASCADE;


--
-- Name: price_verifications price_verifications_price_context_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_verifications
    ADD CONSTRAINT price_verifications_price_context_id_fkey FOREIGN KEY (price_context_id) REFERENCES public.price_contexts(id);


--
-- Name: price_watches price_watches_price_context_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT price_watches_price_context_id_fkey FOREIGN KEY (price_context_id) REFERENCES public.price_contexts(id);


--
-- Name: price_watches price_watches_product_alias_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT price_watches_product_alias_id_fkey FOREIGN KEY (product_alias_id) REFERENCES public.product_aliases(id);


--
-- Name: price_watches price_watches_receipt_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT price_watches_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES public.receipts(id) ON DELETE CASCADE;


--
-- Name: price_watches price_watches_receipt_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.price_watches
    ADD CONSTRAINT price_watches_receipt_item_id_fkey FOREIGN KEY (receipt_item_id) REFERENCES public.receipt_items(id);


--
-- Name: product_aliases product_aliases_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_aliases
    ADD CONSTRAINT product_aliases_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchants(id);


--
-- Name: product_aliases product_aliases_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_aliases
    ADD CONSTRAINT product_aliases_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: receipt_analyses receipt_analyses_receipt_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_analyses
    ADD CONSTRAINT receipt_analyses_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES public.receipts(id) ON DELETE CASCADE;


--
-- Name: receipt_items receipt_items_analysis_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_items
    ADD CONSTRAINT receipt_items_analysis_id_fkey FOREIGN KEY (analysis_id) REFERENCES public.receipt_analyses(id) ON DELETE CASCADE;


--
-- Name: receipt_items receipt_items_price_context_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_items
    ADD CONSTRAINT receipt_items_price_context_id_fkey FOREIGN KEY (price_context_id) REFERENCES public.price_contexts(id);


--
-- Name: receipt_items receipt_items_product_alias_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_items
    ADD CONSTRAINT receipt_items_product_alias_id_fkey FOREIGN KEY (product_alias_id) REFERENCES public.product_aliases(id);


--
-- Name: receipt_items receipt_items_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_items
    ADD CONSTRAINT receipt_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id);


--
-- Name: receipt_items receipt_items_receipt_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipt_items
    ADD CONSTRAINT receipt_items_receipt_id_fkey FOREIGN KEY (receipt_id) REFERENCES public.receipts(id) ON DELETE CASCADE;


--
-- Name: receipts receipts_duplicate_of_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_duplicate_of_id_fkey FOREIGN KEY (duplicate_of_id) REFERENCES public.receipts(id) ON DELETE SET NULL;


--
-- Name: receipts receipts_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchants(id);


--
-- Name: receipts receipts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receipts
    ADD CONSTRAINT receipts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: refund_claims refund_claims_assessment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_claims
    ADD CONSTRAINT refund_claims_assessment_id_fkey FOREIGN KEY (assessment_id) REFERENCES public.eligibility_assessments(id);


--
-- Name: refund_claims refund_claims_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_claims
    ADD CONSTRAINT refund_claims_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchants(id);


--
-- Name: refund_claims refund_claims_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_claims
    ADD CONSTRAINT refund_claims_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: refund_claims refund_claims_watch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_claims
    ADD CONSTRAINT refund_claims_watch_id_fkey FOREIGN KEY (watch_id) REFERENCES public.price_watches(id) ON DELETE CASCADE;


--
-- Name: refund_opportunities refund_opportunities_merchant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_opportunities
    ADD CONSTRAINT refund_opportunities_merchant_id_fkey FOREIGN KEY (merchant_id) REFERENCES public.merchants(id);


--
-- Name: refund_opportunities refund_opportunities_policy_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_opportunities
    ADD CONSTRAINT refund_opportunities_policy_id_fkey FOREIGN KEY (policy_id) REFERENCES public.policies(id);


--
-- Name: refund_opportunities refund_opportunities_watch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_opportunities
    ADD CONSTRAINT refund_opportunities_watch_id_fkey FOREIGN KEY (watch_id) REFERENCES public.price_watches(id) ON DELETE CASCADE;


--
-- Name: refund_payments refund_payments_claim_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_payments
    ADD CONSTRAINT refund_payments_claim_id_fkey FOREIGN KEY (claim_id) REFERENCES public.refund_claims(id) ON DELETE CASCADE;


--
-- Name: refund_payments refund_payments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.refund_payments
    ADD CONSTRAINT refund_payments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: user_roles user_roles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_roles
    ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: product_aliases aliases read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "aliases read" ON public.product_aliases FOR SELECT TO authenticated USING (true);


--
-- Name: audit_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

--
-- Name: price_contexts contexts read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "contexts read" ON public.price_contexts FOR SELECT TO authenticated USING (true);


--
-- Name: eligibility_assessments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.eligibility_assessments ENABLE ROW LEVEL SECURITY;

--
-- Name: engine_controls; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.engine_controls ENABLE ROW LEVEL SECURITY;

--
-- Name: job_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.job_events ENABLE ROW LEVEL SECURITY;

--
-- Name: job_wakeups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.job_wakeups ENABLE ROW LEVEL SECURITY;

--
-- Name: jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: merchants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.merchants ENABLE ROW LEVEL SECURITY;

--
-- Name: merchants merchants public read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "merchants public read" ON public.merchants FOR SELECT TO authenticated, anon USING (true);


--
-- Name: monitoring_authorizations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.monitoring_authorizations ENABLE ROW LEVEL SECURITY;

--
-- Name: monitoring_quota_periods; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.monitoring_quota_periods ENABLE ROW LEVEL SECURITY;

--
-- Name: monitoring_quota_reservations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.monitoring_quota_reservations ENABLE ROW LEVEL SECURITY;

--
-- Name: monitoring_revocation_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.monitoring_revocation_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: notifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

--
-- Name: ocr_expense_ledger; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ocr_expense_ledger ENABLE ROW LEVEL SECURITY;

--
-- Name: ocr_reservation_budget; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ocr_reservation_budget ENABLE ROW LEVEL SECURITY;

--
-- Name: ocr_reservation_daily_count; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ocr_reservation_daily_count ENABLE ROW LEVEL SECURITY;

--
-- Name: refund_claims own claims; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own claims" ON public.refund_claims FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: job_events own job events select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own job events select" ON public.job_events FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: jobs own jobs select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own jobs select" ON public.jobs FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: refund_payments own payments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own payments" ON public.refund_payments FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: profiles own profile select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own profile select" ON public.profiles FOR SELECT TO authenticated USING ((id = ( SELECT auth.uid() AS uid)));


--
-- Name: profiles own profile update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own profile update" ON public.profiles FOR UPDATE TO authenticated USING ((id = ( SELECT auth.uid() AS uid)));


--
-- Name: receipt_analyses own receipt analyses select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own receipt analyses select" ON public.receipt_analyses FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: receipt_items own receipt items select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own receipt items select" ON public.receipt_items FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: receipts own receipts delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own receipts delete" ON public.receipts FOR DELETE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: receipts own receipts select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own receipts select" ON public.receipts FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: user_roles own roles; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "own roles" ON public.user_roles FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: policies; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.policies ENABLE ROW LEVEL SECURITY;

--
-- Name: policies policies public read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "policies public read" ON public.policies FOR SELECT TO authenticated, anon USING (is_active);


--
-- Name: policy_imports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.policy_imports ENABLE ROW LEVEL SECURITY;

--
-- Name: price_collection_tasks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.price_collection_tasks ENABLE ROW LEVEL SECURITY;

--
-- Name: price_contexts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.price_contexts ENABLE ROW LEVEL SECURITY;

--
-- Name: price_observations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.price_observations ENABLE ROW LEVEL SECURITY;

--
-- Name: price_signals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.price_signals ENABLE ROW LEVEL SECURITY;

--
-- Name: price_verifications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.price_verifications ENABLE ROW LEVEL SECURITY;

--
-- Name: price_watches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.price_watches ENABLE ROW LEVEL SECURITY;

--
-- Name: product_aliases; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_aliases ENABLE ROW LEVEL SECURITY;

--
-- Name: product_source_lookups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_source_lookups ENABLE ROW LEVEL SECURITY;

--
-- Name: products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

--
-- Name: products products read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "products read" ON public.products FOR SELECT TO authenticated USING ((validation_status = 'validated'::text));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: receipt_analyses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.receipt_analyses ENABLE ROW LEVEL SECURITY;

--
-- Name: receipt_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.receipt_items ENABLE ROW LEVEL SECURITY;

--
-- Name: receipt_knowledge; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.receipt_knowledge ENABLE ROW LEVEL SECURITY;

--
-- Name: receipts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.receipts ENABLE ROW LEVEL SECURITY;

--
-- Name: refund_claims; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.refund_claims ENABLE ROW LEVEL SECURITY;

--
-- Name: refund_opportunities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.refund_opportunities ENABLE ROW LEVEL SECURITY;

--
-- Name: refund_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.refund_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: user_roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

--
-- Name: receipt_knowledge validated receipt knowledge select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "validated receipt knowledge select" ON public.receipt_knowledge FOR SELECT TO authenticated USING ((validation_status = 'validated'::text));


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT USAGE ON SCHEMA public TO sandbox_exec;


--
-- Name: FUNCTION acquire_receipt_worker(p_worker text, p_lease_seconds integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.acquire_receipt_worker(p_worker text, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.acquire_receipt_worker(p_worker text, p_lease_seconds integer) TO service_role;


--
-- Name: FUNCTION authorize_monitoring_pilot(p_user_id uuid, p_watch_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.authorize_monitoring_pilot(p_user_id uuid, p_watch_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.authorize_monitoring_pilot(p_user_id uuid, p_watch_id uuid) TO service_role;


--
-- Name: FUNCTION cap_ocr_reservation(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cap_ocr_reservation() FROM PUBLIC;


--
-- Name: FUNCTION capture_ocr_expense(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.capture_ocr_expense() FROM PUBLIC;


--
-- Name: TABLE price_collection_tasks; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.price_collection_tasks TO service_role;
GRANT SELECT,INSERT ON TABLE public.price_collection_tasks TO sandbox_exec;


--
-- Name: FUNCTION claim_price_collection_tasks(p_worker text, p_provider text, p_budget_key text, p_cycle date, p_limit integer, p_lease_seconds integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.claim_price_collection_tasks(p_worker text, p_provider text, p_budget_key text, p_cycle date, p_limit integer, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_price_collection_tasks(p_worker text, p_provider text, p_budget_key text, p_cycle date, p_limit integer, p_lease_seconds integer) TO service_role;


--
-- Name: TABLE jobs; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.jobs TO anon;
GRANT ALL ON TABLE public.jobs TO authenticated;
GRANT ALL ON TABLE public.jobs TO service_role;
GRANT SELECT,INSERT ON TABLE public.jobs TO sandbox_exec;


--
-- Name: FUNCTION claim_price_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.claim_price_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_price_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer) TO service_role;


--
-- Name: FUNCTION claim_receipt_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.claim_receipt_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_receipt_jobs(p_worker text, p_batch_size integer, p_lease_seconds integer) TO service_role;


--
-- Name: FUNCTION dealscan_pe_admission_snapshot(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.dealscan_pe_admission_snapshot(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.dealscan_pe_admission_snapshot(p_user_id uuid) TO service_role;


--
-- Name: FUNCTION dealscan_pe_budget_snapshot(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.dealscan_pe_budget_snapshot(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.dealscan_pe_budget_snapshot(p_user_id uuid) TO service_role;


--
-- Name: FUNCTION handle_new_user(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC;
GRANT ALL ON FUNCTION public.handle_new_user() TO service_role;


--
-- Name: FUNCTION has_role(_user_id uuid, _role public.app_role); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) TO authenticated;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) TO service_role;


--
-- Name: FUNCTION monitoring_authorized_plan(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.monitoring_authorized_plan(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.monitoring_authorized_plan(p_user_id uuid) TO service_role;


--
-- Name: FUNCTION monitoring_eligible_candidates(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.monitoring_eligible_candidates(p_user_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.monitoring_eligible_candidates(p_user_id uuid) TO service_role;


--
-- Name: FUNCTION monitoring_pilot_state(p_user_id uuid, p_receipt_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.monitoring_pilot_state(p_user_id uuid, p_receipt_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.monitoring_pilot_state(p_user_id uuid, p_receipt_id uuid) TO service_role;


--
-- Name: FUNCTION monitoring_pilot_state_v12(p_user_id uuid, p_receipt_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.monitoring_pilot_state_v12(p_user_id uuid, p_receipt_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.monitoring_pilot_state_v12(p_user_id uuid, p_receipt_id uuid) TO service_role;


--
-- Name: FUNCTION ocr_expense_month_summary(p_month text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ocr_expense_month_summary(p_month text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ocr_expense_month_summary(p_month text) TO service_role;


--
-- Name: FUNCTION ocr_reservation_budget_status(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ocr_reservation_budget_status() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ocr_reservation_budget_status() TO service_role;


--
-- Name: FUNCTION on_price_observation(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.on_price_observation() FROM PUBLIC;
GRANT ALL ON FUNCTION public.on_price_observation() TO service_role;


--
-- Name: FUNCTION on_receipt_job_enqueued(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.on_receipt_job_enqueued() FROM PUBLIC;
GRANT ALL ON FUNCTION public.on_receipt_job_enqueued() TO service_role;


--
-- Name: FUNCTION plan_price_watch(p_cycle date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.plan_price_watch(p_cycle date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.plan_price_watch(p_cycle date) TO service_role;


--
-- Name: FUNCTION price_radar_context(p_context uuid, p_cycle date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.price_radar_context(p_context uuid, p_cycle date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.price_radar_context(p_context uuid, p_cycle date) TO service_role;


--
-- Name: FUNCTION price_watch_deadline(p_merchant uuid, p_purchase date, p_channel text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.price_watch_deadline(p_merchant uuid, p_purchase date, p_channel text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.price_watch_deadline(p_merchant uuid, p_purchase date, p_channel text) TO service_role;


--
-- Name: FUNCTION price_watch_skip_fees(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.price_watch_skip_fees() TO anon;
GRANT ALL ON FUNCTION public.price_watch_skip_fees() TO authenticated;
GRANT ALL ON FUNCTION public.price_watch_skip_fees() TO service_role;


--
-- Name: FUNCTION receipt_item_fee_stops_watch(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.receipt_item_fee_stops_watch() FROM PUBLIC;
GRANT ALL ON FUNCTION public.receipt_item_fee_stops_watch() TO service_role;


--
-- Name: FUNCTION receipt_session_active(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.receipt_session_active() FROM PUBLIC;
GRANT ALL ON FUNCTION public.receipt_session_active() TO authenticated;
GRANT ALL ON FUNCTION public.receipt_session_active() TO service_role;


--
-- Name: FUNCTION reserve_monitoring_selection(p_user_id uuid, p_watch_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reserve_monitoring_selection(p_user_id uuid, p_watch_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reserve_monitoring_selection(p_user_id uuid, p_watch_ids uuid[]) TO service_role;


--
-- Name: FUNCTION reserve_receipt_ocr_call(p_job uuid, p_analysis uuid, p_worker text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reserve_receipt_ocr_call(p_job uuid, p_analysis uuid, p_worker text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reserve_receipt_ocr_call(p_job uuid, p_analysis uuid, p_worker text) TO service_role;


--
-- Name: FUNCTION revoke_monitoring_pilot(p_user_id uuid, p_watch_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.revoke_monitoring_pilot(p_user_id uuid, p_watch_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.revoke_monitoring_pilot(p_user_id uuid, p_watch_id uuid) TO service_role;


--
-- Name: FUNCTION set_price_watch_policy(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_price_watch_policy() FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_price_watch_policy() TO service_role;


--
-- Name: FUNCTION wake_bluecart_pilot(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.wake_bluecart_pilot() FROM PUBLIC;
GRANT ALL ON FUNCTION public.wake_bluecart_pilot() TO service_role;


--
-- Name: FUNCTION wake_receipt_worker(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.wake_receipt_worker() FROM PUBLIC;
GRANT ALL ON FUNCTION public.wake_receipt_worker() TO service_role;


--
-- Name: TABLE audit_log; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.audit_log TO anon;
GRANT ALL ON TABLE public.audit_log TO authenticated;
GRANT ALL ON TABLE public.audit_log TO service_role;
GRANT SELECT,INSERT ON TABLE public.audit_log TO sandbox_exec;


--
-- Name: TABLE eligibility_assessments; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.eligibility_assessments TO service_role;
GRANT SELECT,INSERT ON TABLE public.eligibility_assessments TO sandbox_exec;


--
-- Name: TABLE engine_controls; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.engine_controls TO anon;
GRANT ALL ON TABLE public.engine_controls TO authenticated;
GRANT ALL ON TABLE public.engine_controls TO service_role;
GRANT SELECT,INSERT ON TABLE public.engine_controls TO sandbox_exec;


--
-- Name: TABLE job_events; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.job_events TO anon;
GRANT ALL ON TABLE public.job_events TO authenticated;
GRANT ALL ON TABLE public.job_events TO service_role;
GRANT SELECT,INSERT ON TABLE public.job_events TO sandbox_exec;


--
-- Name: TABLE job_wakeups; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.job_wakeups TO service_role;
GRANT SELECT,INSERT ON TABLE public.job_wakeups TO sandbox_exec;


--
-- Name: TABLE merchants; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.merchants TO anon;
GRANT ALL ON TABLE public.merchants TO authenticated;
GRANT ALL ON TABLE public.merchants TO service_role;
GRANT SELECT,INSERT ON TABLE public.merchants TO sandbox_exec;


--
-- Name: TABLE monitoring_authorizations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.monitoring_authorizations TO sandbox_exec;
GRANT SELECT ON TABLE public.monitoring_authorizations TO service_role;


--
-- Name: TABLE monitoring_quota_periods; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.monitoring_quota_periods TO sandbox_exec;
GRANT SELECT,INSERT,UPDATE ON TABLE public.monitoring_quota_periods TO service_role;


--
-- Name: TABLE monitoring_quota_reservations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.monitoring_quota_reservations TO sandbox_exec;
GRANT SELECT ON TABLE public.monitoring_quota_reservations TO service_role;


--
-- Name: TABLE monitoring_revocation_audit; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.monitoring_revocation_audit TO sandbox_exec;


--
-- Name: TABLE notifications; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.notifications TO anon;
GRANT ALL ON TABLE public.notifications TO authenticated;
GRANT ALL ON TABLE public.notifications TO service_role;
GRANT SELECT,INSERT ON TABLE public.notifications TO sandbox_exec;


--
-- Name: TABLE ocr_expense_ledger; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.ocr_expense_ledger TO sandbox_exec;
GRANT SELECT ON TABLE public.ocr_expense_ledger TO service_role;


--
-- Name: TABLE ocr_reservation_budget; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.ocr_reservation_budget TO sandbox_exec;
GRANT SELECT ON TABLE public.ocr_reservation_budget TO service_role;


--
-- Name: TABLE ocr_reservation_daily_count; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.ocr_reservation_daily_count TO sandbox_exec;
GRANT SELECT ON TABLE public.ocr_reservation_daily_count TO service_role;


--
-- Name: TABLE policies; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.policies TO anon;
GRANT ALL ON TABLE public.policies TO authenticated;
GRANT ALL ON TABLE public.policies TO service_role;
GRANT SELECT,INSERT ON TABLE public.policies TO sandbox_exec;


--
-- Name: TABLE policy_imports; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.policy_imports TO anon;
GRANT ALL ON TABLE public.policy_imports TO authenticated;
GRANT ALL ON TABLE public.policy_imports TO service_role;
GRANT SELECT,INSERT ON TABLE public.policy_imports TO sandbox_exec;


--
-- Name: TABLE price_contexts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.price_contexts TO anon;
GRANT ALL ON TABLE public.price_contexts TO authenticated;
GRANT ALL ON TABLE public.price_contexts TO service_role;
GRANT SELECT,INSERT ON TABLE public.price_contexts TO sandbox_exec;


--
-- Name: TABLE price_observations; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.price_observations TO anon;
GRANT ALL ON TABLE public.price_observations TO authenticated;
GRANT ALL ON TABLE public.price_observations TO service_role;
GRANT SELECT,INSERT ON TABLE public.price_observations TO sandbox_exec;


--
-- Name: TABLE price_signals; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.price_signals TO anon;
GRANT ALL ON TABLE public.price_signals TO authenticated;
GRANT ALL ON TABLE public.price_signals TO service_role;
GRANT SELECT,INSERT ON TABLE public.price_signals TO sandbox_exec;


--
-- Name: TABLE price_verifications; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.price_verifications TO service_role;
GRANT SELECT,INSERT ON TABLE public.price_verifications TO sandbox_exec;


--
-- Name: TABLE price_watches; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.price_watches TO anon;
GRANT ALL ON TABLE public.price_watches TO authenticated;
GRANT ALL ON TABLE public.price_watches TO service_role;
GRANT SELECT,INSERT ON TABLE public.price_watches TO sandbox_exec;


--
-- Name: TABLE product_aliases; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.product_aliases TO anon;
GRANT ALL ON TABLE public.product_aliases TO authenticated;
GRANT ALL ON TABLE public.product_aliases TO service_role;
GRANT SELECT,INSERT ON TABLE public.product_aliases TO sandbox_exec;


--
-- Name: TABLE product_source_lookups; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.product_source_lookups TO anon;
GRANT ALL ON TABLE public.product_source_lookups TO authenticated;
GRANT ALL ON TABLE public.product_source_lookups TO service_role;
GRANT SELECT,INSERT ON TABLE public.product_source_lookups TO sandbox_exec;


--
-- Name: TABLE products; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.products TO anon;
GRANT ALL ON TABLE public.products TO authenticated;
GRANT ALL ON TABLE public.products TO service_role;
GRANT SELECT,INSERT ON TABLE public.products TO sandbox_exec;


--
-- Name: TABLE profiles; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.profiles TO anon;
GRANT ALL ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;
GRANT SELECT,INSERT ON TABLE public.profiles TO sandbox_exec;


--
-- Name: TABLE receipt_analyses; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.receipt_analyses TO anon;
GRANT ALL ON TABLE public.receipt_analyses TO authenticated;
GRANT ALL ON TABLE public.receipt_analyses TO service_role;
GRANT SELECT,INSERT ON TABLE public.receipt_analyses TO sandbox_exec;


--
-- Name: TABLE receipt_items; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.receipt_items TO anon;
GRANT ALL ON TABLE public.receipt_items TO authenticated;
GRANT ALL ON TABLE public.receipt_items TO service_role;
GRANT SELECT,INSERT ON TABLE public.receipt_items TO sandbox_exec;


--
-- Name: TABLE receipt_knowledge; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.receipt_knowledge TO anon;
GRANT ALL ON TABLE public.receipt_knowledge TO authenticated;
GRANT ALL ON TABLE public.receipt_knowledge TO service_role;
GRANT SELECT,INSERT ON TABLE public.receipt_knowledge TO sandbox_exec;


--
-- Name: TABLE receipts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.receipts TO anon;
GRANT ALL ON TABLE public.receipts TO authenticated;
GRANT ALL ON TABLE public.receipts TO service_role;
GRANT SELECT,INSERT ON TABLE public.receipts TO sandbox_exec;


--
-- Name: TABLE refund_claims; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.refund_claims TO service_role;
GRANT SELECT,INSERT ON TABLE public.refund_claims TO sandbox_exec;
GRANT SELECT ON TABLE public.refund_claims TO authenticated;


--
-- Name: TABLE refund_opportunities; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.refund_opportunities TO anon;
GRANT ALL ON TABLE public.refund_opportunities TO authenticated;
GRANT ALL ON TABLE public.refund_opportunities TO service_role;
GRANT SELECT,INSERT ON TABLE public.refund_opportunities TO sandbox_exec;


--
-- Name: TABLE refund_payments; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.refund_payments TO service_role;
GRANT SELECT,INSERT ON TABLE public.refund_payments TO sandbox_exec;
GRANT SELECT ON TABLE public.refund_payments TO authenticated;


--
-- Name: TABLE user_roles; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.user_roles TO anon;
GRANT ALL ON TABLE public.user_roles TO authenticated;
GRANT ALL ON TABLE public.user_roles TO service_role;
GRANT SELECT,INSERT ON TABLE public.user_roles TO sandbox_exec;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT,USAGE ON SEQUENCES TO sandbox_exec;


--
-- Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT,INSERT ON TABLES TO sandbox_exec;


--
-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -
--

ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;


--
-- PostgreSQL database dump complete
--

\unrestrict NPVDoXVGX8JFjMlEbUKIirbqZ0yTmnAq1e8ZW2eDiwn4cP2gGdXYQMXgl67iEc0


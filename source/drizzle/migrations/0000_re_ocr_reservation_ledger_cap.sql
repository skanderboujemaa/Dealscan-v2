-- RE03: reserve one potentially billable OCR call before dispatch.
CREATE FUNCTION public.reserve_receipt_ocr_call(p_job uuid, p_analysis uuid, p_worker text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION public.reserve_receipt_ocr_call(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_receipt_ocr_call(uuid, uuid, text) TO service_role;
-- RE06: durable OCR expense register, separate from receipt lifetime.
-- Reservation is not proof of dispatch or billing. No historical backfill.
CREATE TABLE public.ocr_expense_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  provider text NOT NULL DEFAULT 'Lovable IA',
  model text,
  input_tokens bigint CHECK (input_tokens >= 0),
  output_tokens bigint CHECK (output_tokens >= 0),
  total_tokens bigint CHECK (total_tokens >= 0),
  billing_status text NOT NULL DEFAULT 'unknown' CHECK (billing_status IN ('unknown','estimated','confirmed')),
  amount_cad numeric(20,8) CHECK (amount_cad >= 0),
  CHECK ((billing_status = 'unknown') = (amount_cad IS NULL))
);
CREATE INDEX ocr_expense_ledger_reserved_idx ON public.ocr_expense_ledger (reserved_at);
ALTER TABLE public.ocr_expense_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ocr_expense_ledger FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ocr_expense_ledger TO service_role;

CREATE FUNCTION public.capture_ocr_expense() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION public.capture_ocr_expense() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER capture_ocr_expense_before_update BEFORE UPDATE OF metrics ON public.receipt_analyses
FOR EACH ROW EXECUTE FUNCTION public.capture_ocr_expense();

-- Aggregation in PostgreSQL, no 5000-row client truncation. This report is
-- independent of the legacy dashboard; do not add the two populations.
CREATE FUNCTION public.ocr_expense_month_summary(p_month text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
$$;
REVOKE ALL ON FUNCTION public.ocr_expense_month_summary(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ocr_expense_month_summary(text) TO service_role;
-- RE07: optional hard cap on potentially billable OCR reservations, not CAD.
-- Disabled until explicitly configured. Existing production behavior is preserved.
CREATE TABLE public.ocr_reservation_budget (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  daily_limit integer CHECK (daily_limit >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.ocr_reservation_budget (singleton, daily_limit) VALUES (true, NULL);
ALTER TABLE public.ocr_reservation_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ocr_reservation_budget FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ocr_reservation_budget TO service_role;

-- Incremental counter avoids rescanning an ever-growing ledger on every call.
CREATE TABLE public.ocr_reservation_daily_count (
  day_utc date PRIMARY KEY,
  used bigint NOT NULL CHECK (used >= 0)
);
INSERT INTO public.ocr_reservation_daily_count (day_utc, used)
SELECT (reserved_at AT TIME ZONE 'UTC')::date, count(*) FROM public.ocr_expense_ledger GROUP BY 1;
ALTER TABLE public.ocr_reservation_daily_count ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ocr_reservation_daily_count FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ocr_reservation_daily_count TO service_role;

CREATE FUNCTION public.cap_ocr_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION public.cap_ocr_reservation() FROM PUBLIC, anon, authenticated, service_role;
-- PostgreSQL runs same-kind triggers alphabetically: cap precedes capture.
CREATE TRIGGER cap_ocr_reservation_before_update BEFORE UPDATE OF metrics ON public.receipt_analyses
FOR EACH ROW EXECUTE FUNCTION public.cap_ocr_reservation();

CREATE FUNCTION public.ocr_reservation_budget_status() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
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
REVOKE ALL ON FUNCTION public.ocr_reservation_budget_status() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ocr_reservation_budget_status() TO service_role;

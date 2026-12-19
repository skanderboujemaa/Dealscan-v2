-- Run ONLY on an isolated migrated PostgreSQL database as migration owner.
-- All changes roll back. This is a single-session behavioral test, not a concurrency test.
BEGIN;
CREATE TEMP TABLE re06_fixture (id integer PRIMARY KEY, metrics jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE TRIGGER cap_ocr_reservation_before_update BEFORE UPDATE OF metrics ON re06_fixture
FOR EACH ROW EXECUTE FUNCTION public.cap_ocr_reservation();
CREATE TRIGGER capture_ocr_expense_before_update BEFORE UPDATE OF metrics ON re06_fixture
FOR EACH ROW EXECUTE FUNCTION public.capture_ocr_expense();
DO $$
DECLARE baseline bigint; ledger_id uuid; affected integer; actual record; summary jsonb; budget jsonb;
BEGIN
  SELECT COALESCE((SELECT used FROM public.ocr_reservation_daily_count WHERE day_utc = (clock_timestamp() AT TIME ZONE 'UTC')::date),0) INTO baseline;
  UPDATE public.ocr_reservation_budget SET daily_limit = baseline + 1 WHERE singleton;
  INSERT INTO re06_fixture (id) VALUES (1),(2);
  UPDATE re06_fixture SET metrics = jsonb_build_object('ocrReservation', jsonb_build_object('reservedAt', clock_timestamp())) WHERE id = 1;
  SELECT (metrics->>'ocrExpenseId')::uuid INTO ledger_id FROM re06_fixture WHERE id = 1;
  IF ledger_id IS NULL THEN RAISE EXCEPTION 'missing ledger reservation'; END IF;
  UPDATE re06_fixture SET metrics = jsonb_build_object('ocrReservation', jsonb_build_object('reservedAt', clock_timestamp())) WHERE id = 2;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 0 THEN RAISE EXCEPTION 'budget not enforced'; END IF;
  UPDATE re06_fixture SET metrics = jsonb_build_object('ocrRecordedAt',clock_timestamp(),'ocrModel','test-model','ocrUsage',jsonb_build_object('inputTokens',42,'outputTokens',12,'totalTokens',54)) WHERE id = 1;
  SELECT * INTO actual FROM public.ocr_expense_ledger WHERE id = ledger_id;
  IF actual.completed_at IS NULL OR actual.input_tokens IS DISTINCT FROM 42::bigint OR actual.billing_status <> 'unknown' OR actual.amount_cad IS NOT NULL THEN RAISE EXCEPTION 'incorrect completion or billing'; END IF;
  DELETE FROM re06_fixture WHERE id = 1;
  IF NOT EXISTS (SELECT 1 FROM public.ocr_expense_ledger WHERE id = ledger_id) THEN RAISE EXCEPTION 'ledger lost after source deletion'; END IF;
  budget := public.ocr_reservation_budget_status();
  IF budget->>'alert' IS DISTINCT FROM 'blocked' THEN RAISE EXCEPTION 'incorrect budget status'; END IF;
  summary := public.ocr_expense_month_summary(to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM'));
  IF (summary->>'reserved')::bigint < 1 THEN RAISE EXCEPTION 'missing monthly aggregate'; END IF;
END;
$$;
ROLLBACK;

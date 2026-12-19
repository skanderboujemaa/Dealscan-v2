-- PE-07.2: isolated DEV only; reviewed draft, not applied.
CREATE SCHEMA dealscan_pe_shadow;
REVOKE ALL ON SCHEMA dealscan_pe_shadow FROM PUBLIC;
CREATE TABLE dealscan_pe_shadow.watch_budget (
 watch_id uuid PRIMARY KEY, cap_microcad bigint NOT NULL DEFAULT 5000 CHECK(cap_microcad BETWEEN 0 AND 5000),
 used_microcad bigint NOT NULL DEFAULT 0 CHECK(used_microcad >= 0 AND used_microcad <= cap_microcad)
);
CREATE TABLE dealscan_pe_shadow.operation (
 operation_id uuid PRIMARY KEY, upper_microcad bigint NOT NULL CHECK(upper_microcad >= 0),
 actual_microcad bigint CHECK(actual_microcad BETWEEN 0 AND upper_microcad), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE dealscan_pe_shadow.allocation (
 operation_id uuid REFERENCES dealscan_pe_shadow.operation, watch_id uuid REFERENCES dealscan_pe_shadow.watch_budget,
 amount_microcad bigint NOT NULL CHECK(amount_microcad >= 0), PRIMARY KEY(operation_id,watch_id)
);
CREATE INDEX ON dealscan_pe_shadow.allocation(watch_id);
CREATE TABLE dealscan_pe_shadow.observation (
 source text NOT NULL, context_id uuid NOT NULL, scope_key text NOT NULL, supplier_ref text NOT NULL,
 observed_at timestamptz NOT NULL, expires_at timestamptz NOT NULL CHECK(expires_at > observed_at),
 price_cents bigint NOT NULL CHECK(price_cents >= 0), currency text NOT NULL CHECK(currency='CAD'),
 conflict boolean NOT NULL DEFAULT false,
 PRIMARY KEY(source,context_id,scope_key,supplier_ref,observed_at)
);
CREATE INDEX ON dealscan_pe_shadow.observation(expires_at);
-- Synthetic shadow reservations only. No provider or production authorization implied.
CREATE FUNCTION dealscan_pe_shadow.reserve(p_id uuid,p_watches uuid[],p_upper bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE n bigint; r record; share bigint; idx bigint:=0;
BEGIN
 IF p_id IS NULL OR p_upper IS NULL OR p_upper<0 OR p_watches IS NULL OR cardinality(p_watches)=0 OR array_position(p_watches,NULL::uuid) IS NOT NULL THEN RAISE EXCEPTION 'invalid reservation'; END IF;
 SELECT count(DISTINCT x) INTO n FROM unnest(p_watches) x;
 IF n<>cardinality(p_watches) THEN RAISE EXCEPTION 'duplicate watches'; END IF;
 INSERT INTO dealscan_pe_shadow.operation(operation_id,upper_microcad) VALUES(p_id,p_upper) ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN false; END IF;
 FOR r IN SELECT * FROM dealscan_pe_shadow.watch_budget WHERE watch_id=ANY(p_watches) ORDER BY watch_id FOR UPDATE LOOP
  idx:=idx+1; share:=p_upper/n+CASE WHEN idx<=p_upper%n THEN 1 ELSE 0 END;
  IF r.used_microcad+share>r.cap_microcad THEN RAISE EXCEPTION 'budget exceeded'; END IF;
  UPDATE dealscan_pe_shadow.watch_budget SET used_microcad=used_microcad+share WHERE watch_id=r.watch_id;
  INSERT INTO dealscan_pe_shadow.allocation VALUES(p_id,r.watch_id,share);
 END LOOP;
 IF idx<>n THEN RAISE EXCEPTION 'unknown watch'; END IF;
 RETURN true;
END $$;
CREATE FUNCTION dealscan_pe_shadow.settle(p_id uuid,p_actual bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE op record; r record; n bigint; idx bigint:=0; share bigint;
BEGIN
 SELECT * INTO STRICT op FROM dealscan_pe_shadow.operation WHERE operation_id=p_id FOR UPDATE;
 IF p_actual IS NULL THEN RETURN false; END IF; -- uncertain cost remains reserved
 IF p_actual<0 OR p_actual>op.upper_microcad THEN RAISE EXCEPTION 'invalid actual cost'; END IF;
 IF op.actual_microcad IS NOT NULL THEN
  IF op.actual_microcad<>p_actual THEN RAISE EXCEPTION 'conflicting settlement'; END IF;
  RETURN true;
 END IF;
 SELECT count(*) INTO n FROM dealscan_pe_shadow.allocation WHERE operation_id=p_id;
 IF n=0 THEN RAISE EXCEPTION 'missing allocations'; END IF;
 FOR r IN SELECT a.watch_id,a.amount_microcad FROM dealscan_pe_shadow.allocation a JOIN dealscan_pe_shadow.watch_budget b USING(watch_id) WHERE a.operation_id=p_id ORDER BY a.watch_id FOR UPDATE OF b LOOP
  idx:=idx+1; share:=p_actual/n+CASE WHEN idx<=p_actual%n THEN 1 ELSE 0 END;
  UPDATE dealscan_pe_shadow.watch_budget SET used_microcad=used_microcad-r.amount_microcad+share WHERE watch_id=r.watch_id;
  UPDATE dealscan_pe_shadow.allocation SET amount_microcad=share WHERE operation_id=p_id AND watch_id=r.watch_id;
 END LOOP;
 UPDATE dealscan_pe_shadow.operation SET actual_microcad=p_actual WHERE operation_id=p_id;
 RETURN true;
END $$;
REVOKE ALL ON ALL TABLES IN SCHEMA dealscan_pe_shadow FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA dealscan_pe_shadow FROM PUBLIC;

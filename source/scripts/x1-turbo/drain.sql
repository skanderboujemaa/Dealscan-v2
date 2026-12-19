\set ON_ERROR_STOP on
\set AUTOCOMMIT on
SET statement_timeout='10s';
SET lock_timeout='5s';
CREATE TEMP TABLE x241_samples(n integer PRIMARY KEY, job uuid NOT NULL UNIQUE, token uuid NOT NULL, claim_ms double precision NOT NULL, finish_ms double precision);
CREATE FUNCTION pg_temp.claim_one(i integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE j jsonb; t timestamptz:=clock_timestamp(); elapsed double precision;
BEGIN
 j:=public.ds_x1_identity_claim(); elapsed:=extract(epoch FROM clock_timestamp()-t)*1000;
 IF j IS NULL OR j->>'reference' NOT LIKE 'x24-active-%' THEN RAISE EXCEPTION 'missing or invalid claim at %',i; END IF;
 INSERT INTO pg_temp.x241_samples VALUES(i,(j->>'id')::uuid,(j->>'lease_token')::uuid,elapsed,NULL);
END $$;
CREATE FUNCTION pg_temp.finish_one(i integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s record; t timestamptz;
BEGIN
 SELECT * INTO STRICT s FROM pg_temp.x241_samples WHERE n=i;
 t:=clock_timestamp();
 IF NOT public.ds_identity_finish(s.job,s.token,true) THEN RAISE EXCEPTION 'finish rejected at %',i; END IF;
 UPDATE pg_temp.x241_samples SET finish_ms=extract(epoch FROM clock_timestamp()-t)*1000 WHERE n=i;
END $$;
-- Each generated SQL statement is sent separately by psql with autocommit.
-- Claim and finish are separate transactions, with persisted state between them.
\o /dev/null
SELECT CASE phase WHEN 1 THEN format('SELECT pg_temp.claim_one(%s)',i) ELSE format('SELECT pg_temp.finish_one(%s)',i) END
 FROM generate_series(1,1000) i CROSS JOIN (VALUES (1),(2)) p(phase) ORDER BY i,phase
\gexec
\o
DO $$ BEGIN IF (SELECT count(*) FROM pg_temp.x241_samples WHERE finish_ms IS NOT NULL)<>1000 THEN RAISE EXCEPTION 'incomplete samples'; END IF; END $$;
-- CSV raw samples contain synthetic job numbers and timings, not lease tokens.
COPY (SELECT n,claim_ms,finish_ms FROM pg_temp.x241_samples ORDER BY n) TO STDOUT WITH CSV HEADER;

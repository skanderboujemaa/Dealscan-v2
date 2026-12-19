-- psql -X -v ON_ERROR_STOP=1 -f scripts/convergence/test-db.sql
-- Standalone disposable empty PostgreSQL only. No permanent objects.
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
IF to_regclass('public.pe33_budget') IS NOT NULL OR to_regclass('public.ds_ident_attempt') IS NOT NULL
   OR to_regprocedure('public.ds_ident_exhaust(uuid)') IS NOT NULL THEN
 RAISE EXCEPTION 'Requires an empty disposable database';
END IF; END $$;
CREATE TABLE public.pe33_budget(id integer primary key);
INSERT INTO public.pe33_budget VALUES(1);
CREATE TABLE public.ds_ident_attempt(id uuid primary key,grant_id uuid,operation text,state text,actual_credits int,credits int,result jsonb);
\ir ../../drizzle/migrations/0033_ident_search_fallback.sql
DO $$
DECLARE a uuid:=gen_random_uuid(); g uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
 r jsonb:='{"status":"provider_failure","rejection":{"reasons":["search_results_missing_or_invalid"]}}';
BEGIN
 INSERT INTO public.ds_ident_attempt VALUES(a,g,'search','uncertain',NULL,1,r);
 IF public.ds_ident_exhaust(a) THEN RAISE EXCEPTION 'uncertain'; END IF;
 UPDATE public.ds_ident_attempt SET state='settled',actual_credits=2 WHERE id=a;
 IF public.ds_ident_exhaust(a) THEN RAISE EXCEPTION 'overspend'; END IF;
 UPDATE public.ds_ident_attempt SET actual_credits=1,result=r||'{"term":"name"}'::jsonb WHERE id=a;
 IF public.ds_ident_exhaust(a) THEN RAISE EXCEPTION 'named'; END IF;
 UPDATE public.ds_ident_attempt SET result=r WHERE id=a;
 INSERT INTO public.ds_ident_attempt VALUES(b,g,'detail','reserved',NULL,1,NULL);
 IF public.ds_ident_exhaust(a) THEN RAISE EXCEPTION 'live detail'; END IF;
 DELETE FROM public.ds_ident_attempt WHERE id=b;
 IF NOT public.ds_ident_exhaust(a) THEN RAISE EXCEPTION 'first fallback'; END IF;
 IF public.ds_ident_exhaust(a) THEN RAISE EXCEPTION 'double exhaustion'; END IF;
 IF NOT EXISTS (SELECT 1 FROM public.ds_ident_attempt WHERE id=a AND actual_credits=1 AND result=r AND state='exhausted') THEN RAISE EXCEPTION 'history lost'; END IF;
 INSERT INTO public.ds_ident_attempt VALUES(b,g,'search','settled',1,1,r);
 IF public.ds_ident_exhaust(b) THEN RAISE EXCEPTION 'repeat fallback'; END IF;
 UPDATE public.ds_ident_attempt SET result='{"status":"candidates","candidates":[]}'::jsonb WHERE id=b;
 IF NOT public.ds_ident_exhaust(b) THEN RAISE EXCEPTION 'empty list'; END IF;
END $$;
ROLLBACK;

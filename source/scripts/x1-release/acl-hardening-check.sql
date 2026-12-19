-- Execute only against the isolated replay database. Explicit checks on effective permissions.
SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname;
SELECT table_name,grantee,privilege_type FROM information_schema.table_privileges WHERE table_schema='public' AND grantee IN ('PUBLIC','anon','authenticated','service_role') ORDER BY table_name,grantee,privilege_type;
SELECT table_name,column_name,grantee,privilege_type FROM information_schema.column_privileges WHERE table_schema='public' AND grantee='authenticated' AND privilege_type<>'SELECT' ORDER BY table_name,column_name,privilege_type;
DO $$ DECLARE c record; r text; t text; f record; BEGIN
 FOR c IN SELECT pc.oid,pc.relname,pc.relrowsecurity FROM pg_class pc JOIN pg_namespace n ON n.oid=pc.relnamespace WHERE n.nspname='public' AND pc.relkind IN ('r','p') LOOP
  IF NOT c.relrowsecurity THEN RAISE EXCEPTION 'RLS disabled: %',c.relname; END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF has_table_privilege(r,c.oid,'TRUNCATE,TRIGGER,REFERENCES,INSERT,UPDATE,DELETE') THEN RAISE EXCEPTION 'unexpected table write/DDL privilege: % %',r,c.relname; END IF;
  END LOOP;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['profiles','receipts','receipt_analyses','receipt_items','jobs','job_events','refund_claims','refund_payments','user_roles'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='x1_active_session_required' AND permissive='RESTRICTIVE') THEN RAISE EXCEPTION 'missing restrictive session policy %',t; END IF;
  IF has_table_privilege('anon',format('public.%I',t),'SELECT') THEN RAISE EXCEPTION 'anon reads %',t; END IF;
  IF NOT has_table_privilege('authenticated',format('public.%I',t),'SELECT') THEN RAISE EXCEPTION 'owner read privilege lost %',t; END IF;
 END LOOP;
 FOREACH t IN ARRAY ARRAY['audit_log','engine_controls','job_wakeups','notifications','policy_imports','price_observations','price_signals','price_watches','product_source_lookups','receipt_knowledge','refund_opportunities'] LOOP
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF has_table_privilege(r,format('public.%I',t),'SELECT') THEN RAISE EXCEPTION 'internal read % %',r,t; END IF;
  END LOOP;
 END LOOP;
 FOR f IN SELECT p.oid,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' LOOP
  IF has_function_privilege('anon',f.oid,'EXECUTE') THEN RAISE EXCEPTION 'anon executes %',f.proname; END IF;
  IF has_function_privilege('authenticated',f.oid,'EXECUTE') AND f.proname NOT IN ('has_role','receipt_session_active') THEN RAISE EXCEPTION 'unexpected authenticated execute %',f.proname; END IF;
 END LOOP;
 IF NOT has_column_privilege('authenticated','public.profiles','display_name','UPDATE') OR has_column_privilege('authenticated','public.profiles','id','UPDATE') THEN RAISE EXCEPTION 'profile column grants invalid'; END IF;
 IF NOT has_table_privilege('anon','public.merchants','SELECT') OR NOT has_table_privilege('anon','public.policies','SELECT') THEN RAISE EXCEPTION 'public catalogue grant lost'; END IF;
END $$;
SELECT 'X301_ACL_PASS' AS result;

-- Inventory actual effective grants on the restored/replayed public schema.
SELECT r.rolname, r.rolcanlogin, r.rolbypassrls, r.rolsuper FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role','sandbox_exec','authenticator') ORDER BY 1;
SELECT c.relname,c.relrowsecurity,has_table_privilege('anon',c.oid,'SELECT') anon_read,has_table_privilege('authenticated',c.oid,'SELECT') authenticated_read,has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE') authenticated_write,has_table_privilege('sandbox_exec',c.oid,'SELECT,INSERT,UPDATE,DELETE') sandbox_access FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY 1;
SELECT p.oid::regprocedure AS function,p.prosecdef,has_function_privilege('anon',p.oid,'EXECUTE') anon_execute,has_function_privilege('authenticated',p.oid,'EXECUTE') authenticated_execute,has_function_privilege('service_role',p.oid,'EXECUTE') service_execute FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY 1::text;
DO $$ DECLARE f text; r text; BEGIN
 FOREACH f IN ARRAY ARRAY['public.ds_walmart_prepare(text,timestamptz,integer)','public.ds_walmart_publish(uuid,integer,uuid,jsonb)','public.launch_publish_reviewed(uuid,integer,uuid,jsonb)','public.launch_open_opportunity(uuid,uuid)','public.ds_x1_declare_refund(uuid,uuid,numeric,boolean)','public.ds_x1_record_payment(uuid,text,numeric)','public.ds_x1_identity_set_mode(text)'] LOOP
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF has_function_privilege(r,f,'EXECUTE') THEN RAISE EXCEPTION 'unexpected effective execute: % %',r,f; END IF;
  END LOOP;
 END LOOP;
 IF (SELECT rolbypassrls FROM pg_roles WHERE rolname='sandbox_exec') THEN RAISE EXCEPTION 'sandbox bypass RLS'; END IF;
 IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND has_table_privilege('sandbox_exec',c.oid,'SELECT,INSERT,UPDATE,DELETE')) THEN RAISE EXCEPTION 'sandbox table privileges'; END IF;
END $$;

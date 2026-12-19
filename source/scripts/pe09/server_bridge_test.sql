-- Run in disposable PostgreSQL after both migration drafts; no real user data.
BEGIN;
DO $$ BEGIN
 IF has_function_privilege('anon','public.dealscan_pe_admission_snapshot(uuid)','EXECUTE') OR has_function_privilege('authenticated','public.dealscan_pe_admission_snapshot(uuid)','EXECUTE') THEN RAISE EXCEPTION 'client access'; END IF;
 IF NOT has_function_privilege('service_role','public.dealscan_pe_admission_snapshot(uuid)','EXECUTE') THEN RAISE EXCEPTION 'server access missing'; END IF;
 IF has_schema_privilege('service_role','dealscan_pe_shadow','USAGE') THEN RAISE EXCEPTION 'direct schema access'; END IF;
 IF has_function_privilege('service_role','dealscan_pe_shadow.reserve(uuid,uuid[],bigint)','EXECUTE') THEN RAISE EXCEPTION 'reservation exposed'; END IF;
 IF (public.dealscan_pe_admission_snapshot(NULL)->>'complete')::boolean THEN RAISE EXCEPTION 'null owner accepted'; END IF;
 IF (public.dealscan_pe_admission_snapshot(NULL)->>'dispatch_allowed')::boolean THEN RAISE EXCEPTION 'dispatch enabled'; END IF;
 IF EXISTS(SELECT 1 FROM public.dealscan_pe_budget_snapshot(NULL)) THEN RAISE EXCEPTION 'null budget leaked'; END IF;
END $$;
ROLLBACK;

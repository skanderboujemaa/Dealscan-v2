SELECT enabled,cap,committed FROM public.pe33_budget WHERE id=1;
SELECT r,has_function_privilege(r,'public.launch_publish_reviewed(uuid,integer,uuid,jsonb)','EXECUTE') AS publish,has_function_privilege(r,'public.pe38_activate_watch(uuid,uuid)','EXECUTE') AS activate FROM unnest(ARRAY['anon','authenticated','service_role','sandbox_exec']) r;
SELECT count(*) AS publication_count FROM public.launch_publication_journal;

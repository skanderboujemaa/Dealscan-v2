\timing on
-- 100,000 unique synthetic users, 1,000 exact contexts, 100 watches per context.
-- This measures accounting over persistent rows, not supplier calls or actual savings.
INSERT INTO public.price_collection_tasks SELECT md5('bench-task-'||i)::uuid,current_date-1,'pe23:bench-'||i,'bluecart_walmart_ca' FROM generate_series(1,1000) i;
INSERT INTO public.pe22_task_watch_bindings SELECT md5('bench-task-'||((i-1)%1000+1))::uuid,md5('bench-user-'||i)::uuid,md5('bench-watch-'||i)::uuid,md5('bench-context-'||((i-1)%1000+1))::uuid FROM generate_series(1,100000) i;
INSERT INTO public.pe22_dispatches SELECT md5('bench-task-'||i)::uuid,1,'settled',1 FROM generate_series(1,999) i;
INSERT INTO public.pe22_dispatches VALUES(md5('bench-task-1000')::uuid,1,'uncertain',NULL);
ANALYZE public.price_collection_tasks;
ANALYZE public.pe22_task_watch_bindings;
ANALYZE public.pe22_dispatches;
SELECT public.ds_x1_mutualization_summary(current_date-1);
DO $$ DECLARE x jsonb:=public.ds_x1_mutualization_summary(current_date-1)->0; BEGIN
 IF x->>'tasks'<>'1000' OR x->>'bound_watches'<>'100000' OR x->>'user_task_links'<>'100000' OR x->>'theoretical_avoided'<>'99000' OR x->>'dispatches'<>'1000' OR x->>'settled_dispatches'<>'999' OR x->>'unresolved_dispatches'<>'1' OR (x->>'known_credits')::numeric<>999 THEN RAISE EXCEPTION 'bad accounting: %',x; END IF;
 RAISE NOTICE 'PASS: 100k users, 99k theoretical avoidances, charges counted once, unresolved separate';
END $$;

-- Isolated fixture: exact 0006 bound function, minimal upstream quota/dispatch stubs.
-- Does not certify historical quota/settlement functions or the DEV schema.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE TABLE public.pe33_budget(id int PRIMARY KEY, committed int NOT NULL DEFAULT 0);
INSERT INTO public.pe33_budget VALUES (1,0);
CREATE TABLE public.ds_ident_grant(id uuid PRIMARY KEY, user_id uuid NOT NULL, provider text NOT NULL, expected_gtin text, store_id text);
CREATE TABLE public.ds_ident_attempt(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grant_id uuid NOT NULL REFERENCES public.ds_ident_grant(id), operation text NOT NULL, state text NOT NULL, credits int NOT NULL, actual_credits int, request_item_id text, result jsonb);
CREATE FUNCTION public.ds_ident_reserve_quota(p_grant uuid,p_user uuid,p_operation text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE a uuid;
BEGIN
 UPDATE public.pe33_budget SET committed=committed+1 WHERE id=1;
 INSERT INTO public.ds_ident_attempt(grant_id,operation,state,credits) VALUES(p_grant,p_operation,'reserved',1) RETURNING id INTO a;
 RETURN a;
END $$;
CREATE FUNCTION public.ds_ident_claim_dispatch(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.ds_ident_reconcile(uuid,integer,integer,jsonb) RETURNS text LANGUAGE sql AS $$ SELECT 'fixture_only'::text $$;
GRANT EXECUTE ON FUNCTION public.ds_ident_reconcile(uuid,integer,integer,jsonb) TO service_role;
CREATE FUNCTION public.ds_ident_reserve_bound(p_grant uuid,p_user uuid,p_gtin text,p_operation text,p_item text,p_store text)
RETURNS TABLE(id uuid,max_credits integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.ds_ident_grant%ROWTYPE; a uuid;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE public.pe33_budget.id=1 FOR UPDATE;
 SELECT * INTO g FROM public.ds_ident_grant x WHERE x.id=p_grant FOR UPDATE;
 IF NOT FOUND OR g.provider<>'bluecart' OR g.expected_gtin IS NULL OR g.store_id IS NULL OR g.expected_gtin IS DISTINCT FROM p_gtin OR g.user_id IS DISTINCT FROM p_user THEN RETURN; END IF;
 IF p_operation='detail' THEN
  IF p_store IS DISTINCT FROM g.store_id OR p_item IS NULL OR NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt x CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(x.result->'candidates')='array' THEN x.result->'candidates' ELSE '[]'::jsonb END) c WHERE x.grant_id=g.id AND x.operation='search' AND x.state='settled' AND x.actual_credits<=x.credits AND c->>'itemId'=p_item) THEN RETURN; END IF;
 ELSIF p_operation IS DISTINCT FROM 'search' OR p_item IS NOT NULL OR p_store IS NOT NULL THEN RETURN; END IF;
 a:=public.ds_ident_reserve_quota(p_grant,p_user,p_operation);
 IF a IS NULL THEN RETURN; END IF;
 UPDATE public.ds_ident_attempt x SET request_item_id=p_item WHERE x.id=a;
 IF NOT public.ds_ident_claim_dispatch(a) THEN RAISE EXCEPTION 'dispatch denied'; END IF;
 RETURN QUERY SELECT x.id,x.credits FROM public.ds_ident_attempt x WHERE x.id=a;
END $$;
REVOKE ALL ON FUNCTION public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text) TO service_role;
INSERT INTO public.ds_ident_grant SELECT md5('grant'||i)::uuid,md5('user'||i)::uuid,'bluecart','00036000566178','1203' FROM generate_series(1,20) i;

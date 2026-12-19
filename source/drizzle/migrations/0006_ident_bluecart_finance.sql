-- Candidate for isolated DEV only. Execute in one transaction as migration owner.
-- if managed platform prohibits naming it in migration.
CREATE TABLE public.ds_ident_grant (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_id uuid NOT NULL REFERENCES public.receipt_items(id),
 user_id uuid NOT NULL, reference text NOT NULL CHECK(reference ~ '^[0-9]{8,14}$'),
 provider text NOT NULL CHECK(provider IN ('scrappa','bluecart','scavio')),
 expires_at timestamptz NOT NULL, enabled boolean NOT NULL DEFAULT false,
 evidence_ref text NOT NULL CHECK(length(trim(evidence_ref))>0),
 rate_cad numeric NOT NULL CHECK(rate_cad>=0 AND rate_cad::text NOT IN ('NaN','Infinity','-Infinity')),
 credit_cap integer NOT NULL CHECK(credit_cap BETWEEN 1 AND 100),
 call_cap integer NOT NULL CHECK(call_cap BETWEEN 1 AND 2),
 search_cost integer NOT NULL CHECK(search_cost>0), detail_cost integer NOT NULL CHECK(detail_cost>0),
 UNIQUE(item_id,provider)
);
CREATE TABLE public.ds_ident_attempt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), grant_id uuid NOT NULL REFERENCES public.ds_ident_grant(id),
 operation text NOT NULL CHECK(operation IN ('search','detail')),
 credits integer NOT NULL CHECK(credits>0), reserved_cad numeric NOT NULL CHECK(reserved_cad>=0),
 actual_cad numeric, state text NOT NULL CHECK(state IN ('reserved','uncertain','settled')),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(grant_id,operation)
);
ALTER TABLE public.ds_ident_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ds_ident_attempt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ds_ident_grant,public.ds_ident_attempt FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ds_ident_reserve(p_grant uuid,p_user uuid,p_operation text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.pe33_budget%ROWTYPE; g public.ds_ident_grant%ROWTYPE; n integer; used integer; cost integer; amount numeric; result uuid;
BEGIN
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND OR NOT b.enabled THEN RETURN NULL; END IF;
 SELECT * INTO g FROM public.ds_ident_grant WHERE id=p_grant FOR UPDATE;
 IF NOT FOUND OR NOT g.enabled OR g.expires_at<=now() OR g.user_id IS DISTINCT FROM p_user THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.receipt_items i JOIN public.receipts r ON r.id=i.receipt_id WHERE i.id=g.item_id AND i.user_id=p_user AND r.user_id=p_user AND r.status='completed' AND r.duplicate_status='none' AND i.line_kind='product' AND i.product_id IS NULL AND i.identification_status IN ('pending','not_identified','candidate') AND g.reference IN (i.merchant_reference,i.upc,i.ean)) THEN RETURN NULL; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('search','detail') THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt WHERE grant_id=g.id AND operation=p_operation) THEN RETURN NULL; END IF;
 IF p_operation='detail' AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt WHERE grant_id=g.id AND operation='search' AND state='settled') THEN RETURN NULL; END IF;
 SELECT count(*),coalesce(sum(credits),0) INTO n,used FROM public.ds_ident_attempt WHERE grant_id=g.id;
 cost:=CASE p_operation WHEN 'search' THEN g.search_cost ELSE g.detail_cost END;
 amount:=ceil(cost*g.rate_cad*1000000)/1000000;
 IF n>=g.call_cap OR used+cost>g.credit_cap OR b.committed+amount>b.cap THEN RETURN NULL; END IF;
 INSERT INTO public.ds_ident_attempt(grant_id,operation,credits,reserved_cad,state) VALUES(g.id,p_operation,cost,amount,'reserved') RETURNING id INTO result;
 UPDATE public.pe33_budget SET committed=committed+amount WHERE id=1;
 RETURN result;
END $$;
CREATE FUNCTION public.ds_ident_settle(p_attempt uuid,p_actual numeric,p_uncertain boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.pe33_budget%ROWTYPE; a public.ds_ident_attempt%ROWTYPE;
BEGIN
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO a FROM public.ds_ident_attempt WHERE id=p_attempt FOR UPDATE;
 IF NOT FOUND OR a.state<>'reserved' OR p_uncertain IS NULL THEN RETURN false; END IF;
 IF p_uncertain THEN UPDATE public.ds_ident_attempt SET state='uncertain' WHERE id=a.id; RETURN true; END IF;
 IF p_actual IS NULL OR p_actual<0 OR p_actual::text IN ('NaN','Infinity','-Infinity') THEN RETURN false; END IF;
 UPDATE public.ds_ident_attempt SET state='settled',actual_cad=p_actual WHERE id=a.id;
 UPDATE public.pe33_budget SET committed=committed-a.reserved_cad+p_actual, enabled=enabled AND p_actual<=a.reserved_cad AND committed-a.reserved_cad+p_actual<=cap WHERE id=1;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ds_ident_reserve(uuid,uuid,text),public.ds_ident_settle(uuid,numeric,boolean) FROM PUBLIC,anon,authenticated,service_role;
-- Candidate: account-period quota shared by identification grants only.
CREATE TABLE public.ds_ident_quota (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider text NOT NULL CHECK(provider IN ('bluecart','scrappa','scavio')),
 account_ref text NOT NULL CHECK(length(trim(account_ref))>0), starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 credit_cap integer NOT NULL CHECK(credit_cap>0), used integer NOT NULL DEFAULT 0 CHECK(used>=0),
 enabled boolean NOT NULL DEFAULT false, CHECK(ends_at>starts_at), UNIQUE(provider,account_ref,starts_at)
);
ALTER TABLE public.ds_ident_grant ADD COLUMN quota_id uuid REFERENCES public.ds_ident_quota(id);
ALTER TABLE public.ds_ident_attempt ADD COLUMN quota_id uuid REFERENCES public.ds_ident_quota(id), ADD COLUMN rate_snapshot numeric, ADD COLUMN dispatch_claimed boolean NOT NULL DEFAULT false, ADD COLUMN actual_credits integer;
ALTER TABLE public.ds_ident_quota ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ds_ident_quota FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.ds_ident_reserve_quota(p_grant uuid,p_user uuid,p_operation text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE g public.ds_ident_grant%ROWTYPE; q public.ds_ident_quota%ROWTYPE; a uuid; c integer;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO g FROM public.ds_ident_grant WHERE id=p_grant FOR UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO q FROM public.ds_ident_quota WHERE id=g.quota_id FOR UPDATE;
 IF NOT FOUND OR NOT q.enabled OR q.provider<>g.provider OR now()<q.starts_at OR now()>=q.ends_at THEN RETURN NULL; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('search','detail') THEN RETURN NULL; END IF;
 c:=CASE p_operation WHEN 'search' THEN g.search_cost ELSE g.detail_cost END;
 IF q.used::bigint+c>q.credit_cap THEN RETURN NULL; END IF;
 a:=public.ds_ident_reserve(p_grant,p_user,p_operation);
 IF a IS NULL THEN RETURN NULL; END IF;
 UPDATE public.ds_ident_quota SET used=used+c WHERE id=q.id;
 UPDATE public.ds_ident_attempt SET quota_id=q.id,rate_snapshot=g.rate_cad WHERE id=a;
 RETURN a;
END $$;
CREATE FUNCTION public.ds_ident_claim_dispatch(p_attempt uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 AND enabled FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 UPDATE public.ds_ident_attempt a SET dispatch_claimed=true FROM public.ds_ident_grant g,public.ds_ident_quota q
 WHERE a.id=p_attempt AND a.grant_id=g.id AND a.quota_id=q.id AND a.state='reserved' AND NOT a.dispatch_claimed
 AND g.enabled AND g.expires_at>now() AND q.enabled AND now()>=q.starts_at AND now()<q.ends_at;
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
END $$;
CREATE FUNCTION public.ds_ident_settle_quota(p_attempt uuid,p_credits integer,p_uncertain boolean) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.ds_ident_attempt%ROWTYPE; ok boolean;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO a FROM public.ds_ident_attempt WHERE id=p_attempt FOR UPDATE;
 IF NOT FOUND OR a.quota_id IS NULL OR NOT a.dispatch_claimed OR a.state<>'reserved' OR p_uncertain IS NULL THEN RETURN false; END IF;
 IF p_uncertain THEN RETURN public.ds_ident_settle(p_attempt,NULL,true); END IF;
 IF p_credits IS NULL OR p_credits<0 THEN RETURN false; END IF;
 ok:=public.ds_ident_settle(p_attempt,ceil(p_credits*a.rate_snapshot*1000000)/1000000,false);
 IF NOT ok THEN RETURN false; END IF;
 UPDATE public.ds_ident_quota SET used=used-a.credits+p_credits,enabled=enabled AND p_credits<=a.credits AND used-a.credits+p_credits<=credit_cap WHERE id=a.quota_id;
 UPDATE public.ds_ident_attempt SET actual_credits=p_credits WHERE id=p_attempt;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ds_ident_reserve_quota(uuid,uuid,text),public.ds_ident_claim_dispatch(uuid),public.ds_ident_settle_quota(uuid,integer,boolean) FROM PUBLIC,anon,authenticated,service_role;
-- Restricted pilot binding. No service_role grants. No catalogue writes.
ALTER TABLE public.ds_ident_grant ADD COLUMN expected_gtin text CHECK(expected_gtin ~ '^\d{14}$'), ADD COLUMN store_id text CHECK(store_id ~ '^\d{1,30}$');
ALTER TABLE public.ds_ident_attempt ADD COLUMN request_item_id text CHECK(request_item_id ~ '^\d{1,30}$'), ADD COLUMN result jsonb;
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
CREATE FUNCTION public.ds_ident_save_result(p_attempt uuid,p_result jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.ds_ident_attempt%ROWTYPE; g public.ds_ident_grant%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO a FROM public.ds_ident_attempt WHERE id=p_attempt FOR UPDATE;
 IF NOT FOUND OR a.state<>'settled' OR a.actual_credits IS NULL OR a.actual_credits>a.credits OR a.result IS NOT NULL OR p_result IS NULL OR octet_length(p_result::text)>65536 THEN RETURN false; END IF;
 SELECT * INTO g FROM public.ds_ident_grant WHERE id=a.grant_id FOR UPDATE;
 IF NOT FOUND OR NOT g.enabled OR g.expires_at<=now() THEN RETURN false; END IF;
 IF a.operation='search' THEN
  IF p_result->>'status' IS DISTINCT FROM 'candidates' OR jsonb_typeof(p_result->'candidates') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 ELSIF a.operation='detail' THEN
  IF p_result->>'status' IS DISTINCT FROM 'identity_candidate' OR p_result#>>'{identity,gtin}' IS DISTINCT FROM g.expected_gtin OR p_result#>>'{identity,itemId}' IS DISTINCT FROM a.request_item_id OR p_result->'pricePublishable' IS DISTINCT FROM 'false'::jsonb THEN RETURN false; END IF;
 ELSE RETURN false; END IF;
 UPDATE public.ds_ident_attempt SET result=p_result WHERE id=a.id; RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text),public.ds_ident_save_result(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- Pont pilote : seules les fonctions du chemin lié sont ouvertes au serveur de confiance (service_role).
-- Les primitives ds_ident_reserve, ds_ident_settle, ds_ident_reserve_quota et ds_ident_claim_dispatch restent fermées à tous les rôles.
CREATE FUNCTION public.ds_ident_pilot_binding(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('grantId',g.id,'userId',g.user_id,'expectedGtin',g.expected_gtin,'storeId',g.store_id,
  'attempts',COALESCE((SELECT jsonb_agg(jsonb_build_object('operation',a.operation,'state',a.state,'credits',a.actual_credits,'result',a.result)) FROM public.ds_ident_attempt a WHERE a.grant_id=g.id),'[]'::jsonb))
 FROM public.ds_ident_grant g
 WHERE g.item_id=p_item AND g.provider='bluecart' AND g.enabled AND g.expires_at>now() AND g.expected_gtin IS NOT NULL AND g.store_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.ds_ident_pilot_binding(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_ident_pilot_binding(uuid),public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text),public.ds_ident_settle_quota(uuid,integer,boolean),public.ds_ident_save_result(uuid,jsonb) TO service_role;

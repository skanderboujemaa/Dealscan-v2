-- Recherche par un autre terme après une recherche facturée restée sans candidat (tous fournisseurs).
-- La recherche vide passe à « exhausted » : elle reste dans l'historique, ses crédits restent comptés dans les plafonds,
-- mais elle ne bloque plus une nouvelle recherche. Une seule tentative vivante par autorisation et par opération.
ALTER TABLE public.ds_ident_attempt DROP CONSTRAINT ds_ident_attempt_state_check;
ALTER TABLE public.ds_ident_attempt ADD CONSTRAINT ds_ident_attempt_state_check CHECK(state IN ('reserved','uncertain','settled','released','exhausted'));
DROP INDEX public.ds_ident_attempt_one_live;
CREATE UNIQUE INDEX ds_ident_attempt_one_live ON public.ds_ident_attempt(grant_id,operation) WHERE state NOT IN ('released','exhausted');
CREATE OR REPLACE FUNCTION public.ds_ident_reserve(p_grant uuid,p_user uuid,p_operation text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.pe33_budget%ROWTYPE; g public.ds_ident_grant%ROWTYPE; n integer; used integer; cost integer; amount numeric; result uuid;
BEGIN
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND OR NOT b.enabled THEN RETURN NULL; END IF;
 SELECT * INTO g FROM public.ds_ident_grant WHERE id=p_grant FOR UPDATE;
 IF NOT FOUND OR NOT g.enabled OR g.expires_at<=now() OR g.user_id IS DISTINCT FROM p_user THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.receipt_items i JOIN public.receipts r ON r.id=i.receipt_id WHERE i.id=g.item_id AND i.user_id=p_user AND r.user_id=p_user AND r.status='completed' AND r.duplicate_status='none' AND i.line_kind='product' AND i.product_id IS NULL AND i.identification_status IN ('pending','not_identified','candidate') AND g.reference IN (i.merchant_reference,i.upc,i.ean)) THEN RETURN NULL; END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('search','detail') THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt WHERE grant_id=g.id AND operation=p_operation AND state NOT IN ('released','exhausted')) THEN RETURN NULL; END IF;
 IF p_operation='detail' AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt WHERE grant_id=g.id AND operation='search' AND state='settled') THEN RETURN NULL; END IF;
 SELECT count(*) FILTER (WHERE state<>'exhausted'),coalesce(sum(credits),0) INTO n,used FROM public.ds_ident_attempt WHERE grant_id=g.id AND state<>'released';
 cost:=CASE p_operation WHEN 'search' THEN g.search_cost ELSE g.detail_cost END;
 amount:=ceil(cost*g.rate_cad*1000000)/1000000;
 IF n>=g.call_cap OR used+cost>g.credit_cap OR b.committed+amount>b.cap THEN RETURN NULL; END IF;
 INSERT INTO public.ds_ident_attempt(grant_id,operation,credits,reserved_cad,state) VALUES(g.id,p_operation,cost,amount,'reserved') RETURNING id INTO result;
 UPDATE public.pe33_budget SET committed=committed+amount WHERE id=1;
 RETURN result;
END $$;
CREATE FUNCTION public.ds_ident_exhaust(p_attempt uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 UPDATE public.ds_ident_attempt a SET state='exhausted'
 WHERE a.id=p_attempt AND a.operation='search' AND a.state='settled' AND a.actual_credits IS NOT NULL
  AND a.result->>'status'='candidates' AND jsonb_typeof(a.result->'candidates')='array' AND jsonb_array_length(a.result->'candidates')=0
  AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt d WHERE d.grant_id=a.grant_id AND d.operation='detail' AND d.state<>'released');
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
END $$;
REVOKE ALL ON FUNCTION public.ds_ident_exhaust(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_ident_exhaust(uuid) TO service_role;

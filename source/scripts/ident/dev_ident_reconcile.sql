-- Rapprochement générique des tentatives incertaines (tous fournisseurs). L'historique n'est jamais supprimé :
-- une tentative non facturée passe à « released » et sa ligne reste en place avec sa preuve.
ALTER TABLE public.ds_ident_attempt DROP CONSTRAINT ds_ident_attempt_state_check;
ALTER TABLE public.ds_ident_attempt ADD CONSTRAINT ds_ident_attempt_state_check CHECK(state IN ('reserved','uncertain','settled','released'));
ALTER TABLE public.ds_ident_attempt DROP CONSTRAINT ds_ident_attempt_grant_id_operation_key;
-- Protection contre la double dépense : une seule tentative vivante par autorisation et par opération.
CREATE UNIQUE INDEX ds_ident_attempt_one_live ON public.ds_ident_attempt(grant_id,operation) WHERE state<>'released';
CREATE TABLE public.ds_ident_reconciliation (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), attempt_id uuid NOT NULL UNIQUE REFERENCES public.ds_ident_attempt(id),
 outcome text NOT NULL CHECK(outcome IN ('not_billed','billed')), billed_credits integer NOT NULL CHECK(billed_credits>=0),
 released_credits integer NOT NULL CHECK(released_credits>=0), released_cad numeric NOT NULL CHECK(released_cad>=0),
 evidence jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ds_ident_reconciliation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ds_ident_reconciliation FROM PUBLIC,anon,authenticated,service_role;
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
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt WHERE grant_id=g.id AND operation=p_operation AND state<>'released') THEN RETURN NULL; END IF;
 IF p_operation='detail' AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt WHERE grant_id=g.id AND operation='search' AND state='settled') THEN RETURN NULL; END IF;
 SELECT count(*),coalesce(sum(credits),0) INTO n,used FROM public.ds_ident_attempt WHERE grant_id=g.id AND state<>'released';
 cost:=CASE p_operation WHEN 'search' THEN g.search_cost ELSE g.detail_cost END;
 amount:=ceil(cost*g.rate_cad*1000000)/1000000;
 IF n>=g.call_cap OR used+cost>g.credit_cap OR b.committed+amount>b.cap THEN RETURN NULL; END IF;
 INSERT INTO public.ds_ident_attempt(grant_id,operation,credits,reserved_cad,state) VALUES(g.id,p_operation,cost,amount,'reserved') RETURNING id INTO result;
 UPDATE public.pe33_budget SET committed=committed+amount WHERE id=1;
 RETURN result;
END $$;
-- p_used_before : compteur du compte fournisseur relevé avant la tentative ; p_used_now : relevé au moment du rapprochement.
-- Délai minimal de 10 minutes après la tentative pour écarter une facturation différée.
CREATE FUNCTION public.ds_ident_reconcile(p_attempt uuid,p_used_before integer,p_used_now integer,p_evidence jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.ds_ident_attempt%ROWTYPE; other integer; billed integer; cad numeric; ev jsonb;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND THEN RETURN 'no_budget'; END IF;
 SELECT * INTO a FROM public.ds_ident_attempt WHERE id=p_attempt FOR UPDATE;
 IF NOT FOUND OR a.state<>'uncertain' OR a.quota_id IS NULL OR a.rate_snapshot IS NULL THEN RETURN 'not_uncertain'; END IF;
 IF p_used_before IS NULL OR p_used_now IS NULL OR p_used_before<0 OR p_used_now<p_used_before OR p_evidence IS NULL OR jsonb_typeof(p_evidence)<>'object' OR octet_length(p_evidence::text)>8192 THEN RETURN 'invalid_evidence'; END IF;
 IF now()<a.created_at+interval '10 minutes' THEN RETURN 'too_early'; END IF;
 PERFORM 1 FROM public.ds_ident_quota WHERE id=a.quota_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt x WHERE x.quota_id=a.quota_id AND x.id<>a.id AND x.state IN ('reserved','uncertain')) THEN RETURN 'ambiguous'; END IF;
 SELECT coalesce(sum(x.actual_credits),0) INTO other FROM public.ds_ident_attempt x WHERE x.quota_id=a.quota_id AND x.id<>a.id AND x.state='settled' AND x.created_at>=a.created_at;
 billed:=p_used_now-p_used_before-other;
 IF billed<0 THEN RETURN 'inconsistent'; END IF;
 ev:=p_evidence||jsonb_build_object('usedBefore',p_used_before,'usedNow',p_used_now,'otherSettledCredits',other,'attemptAt',a.created_at);
 IF billed=0 THEN
  UPDATE public.ds_ident_attempt SET state='released' WHERE id=a.id;
  UPDATE public.pe33_budget SET committed=greatest(committed-a.reserved_cad,0) WHERE id=1;
  UPDATE public.ds_ident_quota SET used=greatest(used-a.credits,0) WHERE id=a.quota_id;
  INSERT INTO public.ds_ident_reconciliation(attempt_id,outcome,billed_credits,released_credits,released_cad,evidence) VALUES(a.id,'not_billed',0,a.credits,a.reserved_cad,ev);
  RETURN 'not_billed';
 END IF;
 cad:=ceil(billed*a.rate_snapshot*1000000)/1000000;
 UPDATE public.ds_ident_attempt SET state='settled',actual_cad=cad,actual_credits=billed WHERE id=a.id;
 UPDATE public.pe33_budget SET committed=committed-a.reserved_cad+cad, enabled=enabled AND cad<=a.reserved_cad AND committed-a.reserved_cad+cad<=cap WHERE id=1;
 UPDATE public.ds_ident_quota SET used=used-a.credits+billed, enabled=enabled AND billed<=a.credits AND used-a.credits+billed<=credit_cap WHERE id=a.quota_id;
 INSERT INTO public.ds_ident_reconciliation(attempt_id,outcome,billed_credits,released_credits,released_cad,evidence) VALUES(a.id,'billed',billed,greatest(a.credits-billed,0),greatest(a.reserved_cad-cad,0),ev);
 RETURN 'billed';
END $$;
REVOKE ALL ON FUNCTION public.ds_ident_reconcile(uuid,integer,integer,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.ds_ident_reconcile(uuid,integer,integer,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.ds_ident_pilot_binding(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('grantId',g.id,'userId',g.user_id,'expectedGtin',g.expected_gtin,'storeId',g.store_id,'provider',g.provider,
  'attempts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'operation',a.operation,'state',a.state,'credits',a.actual_credits,'result',a.result) ORDER BY a.created_at) FROM public.ds_ident_attempt a WHERE a.grant_id=g.id),'[]'::jsonb))
 FROM public.ds_ident_grant g
 WHERE g.item_id=p_item AND g.provider='bluecart' AND g.enabled AND g.expires_at>now() AND g.expected_gtin IS NOT NULL AND g.store_id IS NOT NULL
$$;

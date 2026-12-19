-- Requalification automatique des correspondances marchandes (tous fournisseurs du circuit ds_ident_*).
-- La règle « une seule autorisation par ligne » devient « une seule autorisation ouverte par ligne » : une nouvelle autorisation
-- n'est créée que pour une correspondance invalidée par un relevé, avec historique, plafond de tentatives et délai minimal.
CREATE TABLE public.merchant_match_requalifications(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 match_id uuid NOT NULL REFERENCES public.merchant_product_matches(id),
 grant_id uuid NOT NULL REFERENCES public.ds_ident_grant(id),
 provider text NOT NULL,
 gtin text NOT NULL,
 previous jsonb NOT NULL CHECK (jsonb_typeof(previous)='object'),
 reasons jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(reasons)='array'),
 state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','confirmed','unconfirmed','abandoned')),
 new_ref text,
 opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 closed_at timestamptz,
 CONSTRAINT merchant_match_requalifications_closed CHECK ((state='open')=(closed_at IS NULL))
);
CREATE UNIQUE INDEX merchant_match_requalifications_one_open ON public.merchant_match_requalifications(match_id) WHERE state='open';
CREATE INDEX merchant_match_requalifications_match ON public.merchant_match_requalifications(match_id,opened_at);
CREATE INDEX merchant_match_requalifications_grant ON public.merchant_match_requalifications(grant_id);
ALTER TABLE public.merchant_match_requalifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_match_requalifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.merchant_match_requalifications TO service_role;

ALTER TABLE public.ds_ident_grant DROP CONSTRAINT ds_ident_grant_item_id_provider_key;
CREATE UNIQUE INDEX ds_ident_grant_one_enabled ON public.ds_ident_grant(item_id,provider) WHERE enabled;
CREATE INDEX ds_ident_grant_item ON public.ds_ident_grant(item_id,provider);

CREATE FUNCTION public.ds_match_requalify_open(p_item uuid,p_store text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE b public.pe33_budget%ROWTYPE; cfg public.launch_pilot_control%ROWTYPE; q public.ds_ident_quota%ROWTYPE; mm public.merchant_product_matches%ROWTYPE;
 i record; ex text; ref text; gid uuid; n integer; last timestamptz;
BEGIN
 -- Même verrou que la réservation et l'envoi des relevés : une seule décision financière à la fois.
 SELECT * INTO b FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 IF NOT FOUND THEN RETURN 'budget_closed'; END IF;
 SELECT it.id,it.user_id,it.product_id,it.upc,it.merchant_reference,r.merchant_id INTO i
  FROM public.receipt_items it JOIN public.receipts r ON r.id=it.receipt_id AND r.user_id=it.user_id
  JOIN public.merchants m ON m.id=r.merchant_id JOIN public.receipt_analyses an ON an.id=it.analysis_id AND an.is_current
  WHERE it.id=p_item AND it.line_kind='product' AND it.product_id IS NOT NULL AND m.official_domain='walmart.ca' AND r.duplicate_of_id IS NULL
   AND EXISTS(SELECT 1 FROM public.monitoring_quota_periods mp WHERE mp.user_id=r.user_id AND clock_timestamp()>=mp.starts_at AND clock_timestamp()<mp.ends_at);
 IF NOT FOUND THEN RETURN 'not_eligible'; END IF;
 SELECT * INTO mm FROM public.merchant_product_matches WHERE product_id=i.product_id AND merchant_id=i.merchant_id AND provider='bluecart_walmart_ca' FOR UPDATE;
 IF NOT FOUND OR mm.status<>'invalidated' OR coalesce(mm.evidence->>'requalify','')<>'true' THEN RETURN 'not_needed'; END IF;
 -- Bibliothèque interne d'abord : une autre correspondance vérifiée du même produit chez la même enseigne se réutilise sans appel.
 IF EXISTS(SELECT 1 FROM public.merchant_product_matches o WHERE o.product_id=mm.product_id AND o.merchant_id=mm.merchant_id AND o.id<>mm.id AND o.status='verified') THEN RETURN 'library_match'; END IF;
 -- Justification : une surveillance encore ouverte attend ce produit.
 IF NOT EXISTS(SELECT 1 FROM public.price_watches w WHERE w.receipt_item_id=p_item AND w.watch_until>=current_date) THEN RETURN 'no_open_watch'; END IF;
 -- Une requalification restée ouverte sur une autorisation close ou expirée, sans appel en vol, est classée abandonnée (elle compte dans le plafond).
 UPDATE public.merchant_match_requalifications r SET state='abandoned',closed_at=clock_timestamp()
  WHERE r.match_id=mm.id AND r.state='open'
   AND EXISTS(SELECT 1 FROM public.ds_ident_grant g WHERE g.id=r.grant_id AND (NOT g.enabled OR g.expires_at<=clock_timestamp()))
   AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt a WHERE a.grant_id=r.grant_id AND a.state IN ('reserved','uncertain'));
 IF EXISTS(SELECT 1 FROM public.merchant_match_requalifications r WHERE r.match_id=mm.id AND r.state='open') THEN RETURN 'in_progress'; END IF;
 SELECT count(*),max(r.opened_at) INTO n,last FROM public.merchant_match_requalifications r WHERE r.match_id=mm.id AND r.opened_at>clock_timestamp()-interval '30 days';
 IF n>=2 THEN RETURN 'attempts_exhausted'; END IF;
 IF last IS NOT NULL AND last>clock_timestamp()-interval '12 hours' THEN RETURN 'too_soon'; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt a JOIN public.ds_ident_grant g ON g.id=a.grant_id WHERE g.item_id=p_item AND a.state IN ('reserved','uncertain')) THEN RETURN 'in_flight'; END IF;
 IF p_store IS NULL OR p_store !~ '^[0-9]{1,30}$' THEN RETURN 'store_unknown'; END IF;
 SELECT lpad(p.gtin,14,'0') INTO ex FROM public.products p WHERE p.id=i.product_id;
 IF ex IS NULL OR ex !~ '^[0-9]{14}$' THEN RETURN 'no_barcode'; END IF;
 SELECT * INTO cfg FROM public.launch_pilot_control WHERE singleton;
 IF NOT FOUND OR NOT cfg.enabled OR NOT b.enabled OR b.cap<>0 OR b.committed<>0 OR nullif(btrim(cfg.collection_free_evidence),'') IS NULL
  OR NOT EXISTS(SELECT 1 FROM public.pe33_rates WHERE provider='bluecart_walmart_ca' AND cad_per_credit=0) THEN RETURN 'budget_closed'; END IF;
 SELECT * INTO q FROM public.ds_ident_quota WHERE id=cfg.collection_quota_id FOR UPDATE;
 IF NOT FOUND OR NOT q.enabled OR q.provider<>'bluecart' OR clock_timestamp()<q.starts_at OR clock_timestamp()>=q.ends_at THEN RETURN 'no_envelope'; END IF;
 IF q.used>=q.credit_cap THEN RETURN 'envelope_full'; END IF;
 -- Jamais deux autorisations ouvertes pour le même code-barres.
 IF EXISTS(SELECT 1 FROM public.ds_ident_grant g WHERE g.provider='bluecart' AND g.expected_gtin=ex AND g.enabled AND g.expires_at>clock_timestamp()) THEN RETURN 'duplicate'; END IF;
 UPDATE public.ds_ident_grant SET enabled=false WHERE item_id=p_item AND provider='bluecart' AND enabled;
 ref:=coalesce(substring(coalesce(i.upc,i.merchant_reference) from '^[0-9]{8,14}$'),right(ex,12));
 INSERT INTO public.ds_ident_grant(item_id,user_id,reference,provider,expires_at,enabled,evidence_ref,rate_cad,credit_cap,call_cap,search_cost,detail_cost,quota_id,expected_gtin,store_id,purpose,product_id)
 VALUES(p_item,i.user_id,ref,'bluecart',q.ends_at,true,'Requalification automatique dans l''enveloppe approuvée '||q.account_ref,0,3,2,1,1,q.id,ex,p_store,'merchant_match',i.product_id)
 RETURNING id INTO gid;
 INSERT INTO public.merchant_match_requalifications(match_id,grant_id,provider,gtin,previous,reasons)
 VALUES(mm.id,gid,mm.provider,mm.gtin,
  jsonb_build_object('merchant_ref',mm.merchant_ref,'variant_key',mm.variant_key,'url',mm.url,'title',mm.title,'verified_at',mm.verified_at,'evidence',mm.evidence),
  coalesce((SELECT l.payload->'requalify_reasons' FROM public.product_source_lookups l WHERE l.source=mm.provider AND l.gtin='match:'||mm.gtin AND jsonb_typeof(l.payload->'requalify_reasons')='array' LIMIT 1),'[]'::jsonb));
 RETURN 'granted';
END $fn$;

CREATE FUNCTION public.ds_match_requalify_settle(p_item uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE r public.merchant_match_requalifications%ROWTYPE; mm public.merchant_product_matches%ROWTYPE;
BEGIN
 SELECT r0.* INTO r FROM public.merchant_match_requalifications r0 JOIN public.ds_ident_grant g ON g.id=r0.grant_id
  WHERE g.item_id=p_item AND r0.state='open' FOR UPDATE OF r0;
 IF NOT FOUND THEN RETURN 'none'; END IF;
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt a WHERE a.grant_id=r.grant_id AND a.state IN ('reserved','uncertain')) THEN RETURN 'in_flight'; END IF;
 SELECT * INTO mm FROM public.merchant_product_matches WHERE id=r.match_id;
 -- Confirmée seulement si la fiche a de nouveau vérifié la correspondance après l'ouverture ; l'état vient de la base, jamais de l'appelant.
 IF mm.status='verified' AND mm.verified_at>=r.opened_at THEN
  UPDATE public.merchant_match_requalifications SET state='confirmed',new_ref=mm.merchant_ref,closed_at=clock_timestamp() WHERE id=r.id;
  RETURN 'confirmed';
 END IF;
 UPDATE public.merchant_match_requalifications SET state='unconfirmed',closed_at=clock_timestamp() WHERE id=r.id;
 RETURN 'unconfirmed';
END $fn$;

REVOKE ALL ON FUNCTION public.ds_match_requalify_open(uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ds_match_requalify_settle(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ds_match_requalify_open(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ds_match_requalify_settle(uuid) TO service_role;

-- Preuves des réponses refusées et clôture générique (tous fournisseurs). Aucune table nouvelle ; les droits existants sont conservés.
CREATE OR REPLACE FUNCTION public.ds_ident_save_result(p_attempt uuid,p_result jsonb) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.ds_ident_attempt%ROWTYPE; g public.ds_ident_grant%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 SELECT * INTO a FROM public.ds_ident_attempt WHERE id=p_attempt FOR UPDATE;
 IF NOT FOUND OR a.state<>'settled' OR a.actual_credits IS NULL OR a.actual_credits>a.credits OR a.result IS NOT NULL OR p_result IS NULL OR octet_length(p_result::text)>65536 THEN RETURN false; END IF;
 SELECT * INTO g FROM public.ds_ident_grant WHERE id=a.grant_id FOR UPDATE;
 IF NOT FOUND OR NOT g.enabled OR g.expires_at<=now() THEN RETURN false; END IF;
 IF p_result->>'status' IN ('unconfirmed','provider_failure','wrong_market') THEN
  -- Réponse refusée : motifs détaillés obligatoires, jamais d'identité ni de secret.
  IF a.operation NOT IN ('search','detail') OR (p_result->>'status'='unconfirmed' AND a.operation<>'detail') THEN RETURN false; END IF;
  IF jsonb_typeof(p_result#>'{rejection,reasons}') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p_result#>'{rejection,reasons}')=0 OR p_result ? 'identity' OR p_result::text ~* 'api_key=[0-9a-z]' THEN RETURN false; END IF;
 ELSIF a.operation='search' THEN
  IF p_result->>'status' IS DISTINCT FROM 'candidates' OR jsonb_typeof(p_result->'candidates') IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 ELSIF a.operation='detail' THEN
  IF p_result->>'status' IS DISTINCT FROM 'identity_candidate' OR p_result#>>'{identity,gtin}' IS DISTINCT FROM g.expected_gtin OR p_result#>>'{identity,itemId}' IS DISTINCT FROM a.request_item_id OR p_result->'pricePublishable' IS DISTINCT FROM 'false'::jsonb THEN RETURN false; END IF;
 ELSE RETURN false; END IF;
 UPDATE public.ds_ident_attempt SET result=p_result WHERE id=a.id; RETURN true;
END $$;

-- Clôture sans appel : fiche refusée, ou recherche réglée dont aucun candidat n'est retenu (aucune fiche en cours).
-- La tentative reste dans l'historique, ses crédits restent comptés dans les plafonds ; elle ne bloque plus la suite.
CREATE OR REPLACE FUNCTION public.ds_ident_exhaust(p_attempt uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE n integer;
BEGIN
 PERFORM 1 FROM public.pe33_budget WHERE id=1 FOR UPDATE;
 UPDATE public.ds_ident_attempt a SET state='exhausted'
 WHERE a.id=p_attempt AND a.state='settled' AND a.actual_credits IS NOT NULL AND (
  (a.operation='detail' AND a.result->>'status' IN ('unconfirmed','provider_failure','wrong_market'))
  OR (a.operation='search' AND a.result->>'status'='candidates' AND jsonb_typeof(a.result->'candidates')='array'
      AND NOT EXISTS(SELECT 1 FROM public.ds_ident_attempt d WHERE d.grant_id=a.grant_id AND d.operation='detail' AND d.state NOT IN ('released','exhausted'))));
 GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
END $$;
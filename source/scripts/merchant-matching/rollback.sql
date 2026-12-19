-- Retour arrière du Merchant Matching Engine. À exécuter par le propriétaire de la base, dans une transaction, circuits éteints.
-- Partie A (0012, testée à l'installation : les quatre fonctions reviennent à l'identique).
DO $r$
DECLARE r record; def text;
BEGIN
 FOR r IN SELECT * FROM (VALUES
  ('public.ds_walmart_prepare(text,timestamptz,integer)',$a$SELECT * INTO c FROM public.price_contexts WHERE id=w.price_context_id;$a$,$b$SELECT * INTO c FROM public.price_contexts WHERE id=public.ds_watch_observation_context(w.id);$b$),
  ('public.pe22_task_authorized(uuid)',$a$JOIN public.price_contexts c ON c.id=p.context_id$a$,$b$JOIN public.price_contexts c ON c.id=public.ds_watch_observation_context(p.watch_id)$b$),
  ('public.pe22_task_authorized(uuid)',$a$AND p.context_id=b.context_id AND$a$,$b$AND c.id=b.context_id AND$b$),
  ('public.launch_publish_reviewed(uuid,integer,uuid,jsonb)',$a$a.watch_id=b.watch_id AND a.context_id=p_context$a$,$b$a.watch_id=b.watch_id AND public.ds_watch_observation_context(a.watch_id)=p_context$b$),
  ('public.launch_open_opportunity(uuid,uuid)',$a$b.context_id=w.price_context_id AND a.watch_id=w.id$a$,$b$b.context_id=public.ds_watch_observation_context(w.id) AND a.watch_id=w.id$b$),
  ('public.launch_open_opportunity(uuid,uuid)',$a$WHERE id=w.price_context_id FOR SHARE$a$,$b$WHERE id=public.ds_watch_observation_context(w.id) FOR SHARE$b$)
 ) v(fn,frag_old,frag_new) LOOP
  def:=pg_get_functiondef(r.fn::regprocedure);
  IF (length(def)-length(replace(def,r.frag_new,'')))/length(r.frag_new)<>1 THEN RAISE EXCEPTION 'fragment introuvable ou ambigu dans % : %',r.fn,r.frag_new; END IF;
  EXECUTE replace(def,r.frag_new,r.frag_old);
 END LOOP;
END $r$;
DROP FUNCTION public.ds_watch_observation_context(uuid);

-- Partie B (0011, NON testée). Refusée s'il existe une correspondance, un lien ou une autorisation de correspondance : conserver l'historique et désactiver plutôt que supprimer.
DO $r$
DECLARE def text; old text:=$o$i.product_id IS NULL AND i.identification_status IN ('pending','not_identified','candidate')$o$;
 new text:=$n$((g.purpose='identify' AND i.product_id IS NULL AND i.identification_status IN ('pending','not_identified','candidate')) OR (g.purpose='merchant_match' AND i.product_id IS NOT NULL AND i.product_id=g.product_id AND i.identification_status='confirmed' AND EXISTS(SELECT 1 FROM public.products pr WHERE pr.id=g.product_id AND lpad(pr.gtin,14,'0')=g.expected_gtin)))$n$;
BEGIN
 IF EXISTS(SELECT 1 FROM public.merchant_product_matches) OR EXISTS(SELECT 1 FROM public.watch_observation_links) OR EXISTS(SELECT 1 FROM public.ds_ident_grant WHERE purpose<>'identify') THEN RAISE EXCEPTION 'historique de correspondance présent : retour arrière refusé'; END IF;
 def:=pg_get_functiondef('public.ds_ident_reserve(uuid,uuid,text)'::regprocedure);
 IF position(new in def)=0 THEN RAISE EXCEPTION 'ds_ident_reserve : condition attendue introuvable'; END IF;
 EXECUTE replace(def,new,old);
END $r$;
CREATE OR REPLACE FUNCTION public.ds_ident_pilot_binding(p_item uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
 SELECT jsonb_build_object('grantId',g.id,'userId',g.user_id,'expectedGtin',g.expected_gtin,'storeId',g.store_id,'provider',g.provider,
  'attempts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'operation',a.operation,'state',a.state,'credits',a.actual_credits,'result',a.result) ORDER BY a.created_at) FROM public.ds_ident_attempt a WHERE a.grant_id=g.id),'[]'::jsonb))
 FROM public.ds_ident_grant g
 WHERE g.item_id=p_item AND g.provider='bluecart' AND g.enabled AND g.expires_at>now() AND g.expected_gtin IS NOT NULL AND g.store_id IS NOT NULL
$function$;
ALTER TABLE public.ds_ident_grant DROP CONSTRAINT ds_ident_grant_purpose_product, DROP COLUMN purpose, DROP COLUMN product_id;
DROP TABLE public.watch_observation_links;
DROP TABLE public.merchant_product_matches;
-- La politique Walmart réelle (WALMART-CA-PRIX-2026-12-16) est une donnée : la désactiver et réactiver TEST-RE14-WALMART-CA si nécessaire.

-- Merchant Matching Engine (générique) : correspondance vérifiée produit ↔ référence marchande, et lien entre un achat et le contexte où son prix est observé.
CREATE TABLE public.merchant_product_matches(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 merchant_id uuid NOT NULL REFERENCES public.merchants(id),
 product_id uuid NOT NULL REFERENCES public.products(id),
 provider text NOT NULL CHECK(btrim(provider)<>''),
 variant_key text NOT NULL DEFAULT '' CHECK(variant_key=btrim(variant_key) AND position('|' in variant_key)=0),
 merchant_ref text NOT NULL CHECK(merchant_ref ~ '^[0-9A-Za-z_-]{1,64}$'),
 url text CHECK(url IS NULL OR url ~ '^https://'),
 title text NOT NULL CHECK(btrim(title)<>''),
 gtin text NOT NULL CHECK(gtin ~ '^[0-9]{8,14}$'),
 status text NOT NULL DEFAULT 'verified' CHECK(status IN ('verified','invalidated')),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object'),
 verified_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(merchant_id,product_id,provider)
);
ALTER TABLE public.merchant_product_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.merchant_product_matches FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.merchant_product_matches TO service_role;

-- Le canal d'achat reste celui du contexte de la surveillance ; le canal d'observation du prix est porté par ce lien, jamais par l'achat.
CREATE TABLE public.watch_observation_links(
 watch_id uuid PRIMARY KEY REFERENCES public.price_watches(id) ON DELETE CASCADE,
 observation_context_id uuid NOT NULL REFERENCES public.price_contexts(id),
 match_id uuid NOT NULL REFERENCES public.merchant_product_matches(id),
 purchase_channel text NOT NULL,
 observation_channel text NOT NULL,
 policy_id uuid REFERENCES public.policies(id),
 basis jsonb NOT NULL CHECK(jsonb_typeof(basis)='object'),
 linked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.watch_observation_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.watch_observation_links FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.watch_observation_links TO service_role;

-- Une autorisation peut désormais viser un produit déjà identifié, pour chercher sa référence marchande.
ALTER TABLE public.ds_ident_grant ADD COLUMN purpose text NOT NULL DEFAULT 'identify' CHECK(purpose IN ('identify','merchant_match')),
 ADD COLUMN product_id uuid REFERENCES public.products(id),
 ADD CONSTRAINT ds_ident_grant_purpose_product CHECK((purpose='merchant_match')=(product_id IS NOT NULL));

-- Même réservation, même quota, mêmes plafonds : seule la condition sur la ligne du ticket dépend de l'objet de l'autorisation.
DO $mm$
DECLARE def text; old text:=$o$i.product_id IS NULL AND i.identification_status IN ('pending','not_identified','candidate')$o$;
 new text:=$n$((g.purpose='identify' AND i.product_id IS NULL AND i.identification_status IN ('pending','not_identified','candidate')) OR (g.purpose='merchant_match' AND i.product_id IS NOT NULL AND i.product_id=g.product_id AND i.identification_status='confirmed' AND EXISTS(SELECT 1 FROM public.products pr WHERE pr.id=g.product_id AND lpad(pr.gtin,14,'0')=g.expected_gtin)))$n$;
BEGIN
 def:=pg_get_functiondef('public.ds_ident_reserve(uuid,uuid,text)'::regprocedure);
 IF position(old in def)=0 OR position(old in substring(def from position(old in def)+length(old)))<>0 THEN RAISE EXCEPTION 'ds_ident_reserve: condition attendue introuvable ou ambiguë'; END IF;
 EXECUTE replace(def,old,new);
END $mm$;

CREATE OR REPLACE FUNCTION public.ds_ident_pilot_binding(p_item uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $function$
 SELECT jsonb_build_object('grantId',g.id,'userId',g.user_id,'expectedGtin',g.expected_gtin,'storeId',g.store_id,'provider',g.provider,'purpose',g.purpose,'productId',g.product_id,
  'attempts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'operation',a.operation,'state',a.state,'credits',a.actual_credits,'result',a.result) ORDER BY a.created_at) FROM public.ds_ident_attempt a WHERE a.grant_id=g.id),'[]'::jsonb))
 FROM public.ds_ident_grant g
 WHERE g.item_id=p_item AND g.provider='bluecart' AND g.enabled AND g.expires_at>now() AND g.expected_gtin IS NOT NULL AND g.store_id IS NOT NULL
$function$;
-- Portée « prix en ligne non localisé » : un contexte d'observation de zone 'online' (site de l'enseigne, magasin non confirmé) est relevé,
-- publié et comparé comme prix en ligne, jamais comme prix d'un magasin. Prix unitaire non imprimé : total / quantité.
-- Installation : applique, annule (contrôle d'identité des quatre fonctions), puis applique de nouveau, dans la même transaction.
DO $m$
DECLARE frags text[][] := ARRAY[
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,$a$c.zone_key !~ '^store:[0-9]+$' THEN$a$,$b$(c.zone_key !~ '^store:[0-9]+$' AND c.zone_key<>'online') THEN$b$],
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,$a$substring(c.zone_key from 7),'local',m.item_id$a$,$b$CASE WHEN c.zone_key='online' THEN NULL ELSE substring(c.zone_key from 7) END,CASE WHEN c.zone_key='online' THEN 'online' ELSE 'local' END,m.item_id$b$],
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,$a$OR t.store<>substring(c.zone_key from 7) OR$a$,$b$OR t.store IS DISTINCT FROM (CASE WHEN c.zone_key='online' THEN NULL ELSE substring(c.zone_key from 7) END) OR$b$],
  ARRAY[$f$public.ds_walmart_prepare(text,timestamptz,integer)$f$,$a$'store',t.store,'zoneKey'$a$,$b$'scope',t.scope,'store',t.store,'zoneKey'$b$],
  ARRAY[$f$public.pe22_task_authorized(uuid)$f$,$a$AND c.zone_key='store:'||t.store AND c.channel='online'$a$,$b$AND ((c.zone_key='store:'||t.store AND t.scope='local') OR (c.zone_key='online' AND t.store IS NULL AND t.scope='online')) AND c.channel='online'$b$],
  ARRAY[$f$public.pe22_task_authorized(uuid)$f$,$a$AND t.indicative AND t.scope='local' AND w.status$a$,$b$AND t.indicative AND w.status$b$],
  ARRAY[$f$public.launch_publish_reviewed(uuid,integer,uuid,jsonb)$f$,$a$OR c.zone_key IS DISTINCT FROM ('store:'||t.store) OR t.collection_key$a$,$b$OR NOT ((c.zone_key='online' AND t.store IS NULL AND t.scope='online') OR (t.store IS NOT NULL AND t.scope='local' AND c.zone_key='store:'||t.store)) OR t.collection_key$b$],
  ARRAY[$f$public.launch_publish_reviewed(uuid,integer,uuid,jsonb)$f$,$a$OR t.scope<>'local' OR NOT t.indicative$a$,$b$OR t.scope NOT IN ('local','online') OR NOT t.indicative$b$],
  ARRAY[$f$public.launch_open_opportunity(uuid,uuid)$f$,$a$OR c.zone_key NOT LIKE 'store:%' OR c.variant_key=''$a$,$b$OR (c.zone_key NOT LIKE 'store:%' AND c.zone_key<>'online') OR c.variant_key=''$b$],
  ARRAY[$f$public.launch_open_opportunity(uuid,uuid)$f$,$a$OR i.unit_price IS DISTINCT FROM w.paid_unit_price THEN$a$,$b$OR coalesce(i.unit_price,round(i.total_price/i.quantity,2)) IS DISTINCT FROM w.paid_unit_price THEN$b$],
  ARRAY[$f$public.launch_open_opportunity(uuid,uuid)$f$,$a$jsonb_build_object('source','launch_reviewed','observation_id',o.id,'observed_at',stamp)$a$,$b$jsonb_build_object('source','launch_reviewed','observation_id',o.id,'observed_at',stamp,'price_scope',CASE WHEN c.zone_key='online' THEN 'online_unlocalized' ELSE 'store_localized' END)$b$]
 ];
 before jsonb := '{}'::jsonb; def text; i integer; pass integer; fn text; o text; n text;
BEGIN
 FOR i IN 1..array_length(frags,1) LOOP before := before || jsonb_build_object(frags[i][1], md5(pg_get_functiondef(frags[i][1]::regprocedure))); END LOOP;
 FOREACH pass IN ARRAY ARRAY[1,2,3] LOOP
  FOR i IN 1..array_length(frags,1) LOOP
   fn := frags[i][1];
   IF pass=2 THEN o := frags[i][3]; n := frags[i][2]; ELSE o := frags[i][2]; n := frags[i][3]; END IF;
   def := pg_get_functiondef(fn::regprocedure);
   IF (length(def)-length(replace(def,o,'')))/length(o)<>1 THEN RAISE EXCEPTION 'fragment introuvable ou ambigu (passe %) dans % : %',pass,fn,o; END IF;
   EXECUTE replace(def,o,n);
  END LOOP;
  IF pass=2 THEN
   FOR i IN 1..array_length(frags,1) LOOP
    IF md5(pg_get_functiondef(frags[i][1]::regprocedure)) IS DISTINCT FROM before->>frags[i][1] THEN RAISE EXCEPTION 'retour arrière non identique : %',frags[i][1]; END IF;
   END LOOP;
  END IF;
 END LOOP;
END $m$;

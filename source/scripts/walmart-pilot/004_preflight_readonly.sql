-- Operator only. Read-only aggregates, no user identifiers, no product or secret disclosure.
BEGIN READ ONLY;
WITH watches AS (
 SELECT w.id,w.user_id,w.identity_confirmed,w.status,c.id context_id,c.is_complete,c.variant_key,c.channel,c.zone_key,c.country,c.currency,c.seller,p.gtin,
 EXISTS(SELECT 1 FROM public.monitoring_authorized_plan(w.user_id) a WHERE a.watch_id=w.id AND a.context_id=c.id) AS authorized,
 EXISTS(SELECT 1 FROM public.product_source_lookups l WHERE l.source='bluecart_walmart_ca' AND l.gtin='match:'||p.gtin AND l.found AND l.payload->>'status'='confirmed' AND l.payload->>'upc'=p.gtin AND l.payload->>'variant_key'=c.variant_key AND l.payload->>'item_id' ~ '^[0-9]{1,30}$' AND nullif(btrim(l.payload->>'title'),'') IS NOT NULL AND l.fetched_at BETWEEN now()-interval '24 hours' AND now()) AS mapping_ready
 FROM public.price_watches w JOIN public.price_contexts c ON c.id=w.price_context_id JOIN public.products p ON p.id=c.product_id JOIN public.merchants m ON m.id=c.merchant_id WHERE m.official_domain='walmart.ca' AND w.identity_confirmed
)
SELECT count(*) AS identified_walmart_watches,count(*) FILTER(WHERE authorized) AS authorized,
 count(*) FILTER(WHERE btrim(variant_key)='') AS blank_variant,count(*) FILTER(WHERE channel<>'online') AS non_online_context,
 count(*) FILTER(WHERE NOT mapping_ready) AS no_fresh_exact_merchant_mapping,
 count(*) FILTER(WHERE authorized AND mapping_ready AND is_complete AND btrim(variant_key)<>'' AND channel='online' AND zone_key ~ '^store:[0-9]+$' AND country='CA' AND currency='CAD' AND seller='merchant') AS ready_contexts
FROM watches;
SELECT enabled,cap,committed FROM public.pe33_budget WHERE id=1;
SELECT count(*) FILTER(WHERE enabled AND starts_at<=now() AND ends_at>now()) AS active_bluecart_quotas FROM public.ds_ident_quota WHERE provider='bluecart';
SELECT count(*) AS unresolved_bluecart_identification FROM public.ds_ident_attempt a JOIN public.ds_ident_grant g ON g.id=a.grant_id WHERE g.provider='bluecart' AND a.state IN ('reserved','uncertain');
SELECT count(*) AS unresolved_bluecart_collection FROM public.pe22_dispatches d JOIN public.price_collection_tasks t ON t.id=d.task_id WHERE t.provider='bluecart_walmart_ca' AND d.state IN ('dispatched','uncertain');
ROLLBACK;

#!/usr/bin/env bash
# Essai sur une base PostgreSQL locale jetable (jamais Lovable Cloud) : schéma minimal des tables lues par la requalification,
# installation, scénarios, concurrence réelle (20 sessions simultanées) et retour arrière.
set -euo pipefail
D=$(mktemp -d /tmp/pgreq.XXXXXX); H=$(dirname "$(readlink -f "$0")"); export PGHOST=$D PGPORT=54399 PGDATABASE=postgres
U=$(id -un); if [ "$(id -u)" = 0 ]; then U=$(id -un postgres 2>/dev/null || echo nobody); chown -R "$U" "$D"; fi; export PGUSER=$U
run() { if [ "$(id -u)" = 0 ]; then su "$U" -s /bin/bash -c "PATH=$PATH; $*"; else bash -c "$*"; fi; }
run "initdb -D $D/data -A trust >/dev/null"; run "pg_ctl -D $D/data -o '-k $D -p $PGPORT -c listen_addresses=' -l $D/log -w start >/dev/null"
trap 'run "pg_ctl -D $D/data -m immediate stop >/dev/null" || true; rm -rf "$D"' EXIT
P="psql -X -q -v ON_ERROR_STOP=1 -At"
$P <<'SQL'
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.pe33_budget(id integer PRIMARY KEY,enabled boolean NOT NULL DEFAULT false,cap numeric NOT NULL,committed numeric NOT NULL DEFAULT 0);
CREATE TABLE public.pe33_rates(provider text PRIMARY KEY,cad_per_credit numeric NOT NULL);
CREATE TABLE public.merchants(id uuid PRIMARY KEY,official_domain text);
CREATE TABLE public.products(id uuid PRIMARY KEY,gtin text NOT NULL);
CREATE TABLE public.receipts(id uuid PRIMARY KEY,user_id uuid NOT NULL,merchant_id uuid,duplicate_of_id uuid);
CREATE TABLE public.receipt_analyses(id uuid PRIMARY KEY,is_current boolean NOT NULL);
CREATE TABLE public.receipt_items(id uuid PRIMARY KEY,user_id uuid NOT NULL,receipt_id uuid NOT NULL,analysis_id uuid NOT NULL,line_kind text NOT NULL,product_id uuid,upc text,merchant_reference text);
CREATE TABLE public.monitoring_quota_periods(user_id uuid,starts_at timestamptz,ends_at timestamptz);
CREATE TABLE public.price_watches(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),receipt_item_id uuid,watch_until date);
CREATE TABLE public.product_source_lookups(source text,gtin text,found boolean,payload jsonb);
CREATE TABLE public.ds_ident_quota(id uuid PRIMARY KEY,provider text NOT NULL,account_ref text NOT NULL,starts_at timestamptz NOT NULL,ends_at timestamptz NOT NULL,credit_cap integer NOT NULL,used integer NOT NULL DEFAULT 0,enabled boolean NOT NULL DEFAULT false);
CREATE TABLE public.launch_pilot_control(singleton boolean PRIMARY KEY DEFAULT true,enabled boolean NOT NULL DEFAULT false,collection_quota_id uuid,collection_free_evidence text);
CREATE TABLE public.ds_ident_grant(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),item_id uuid NOT NULL REFERENCES public.receipt_items(id),user_id uuid NOT NULL,reference text NOT NULL,provider text NOT NULL,expires_at timestamptz NOT NULL,enabled boolean NOT NULL DEFAULT false,evidence_ref text NOT NULL,rate_cad numeric NOT NULL,credit_cap integer NOT NULL,call_cap integer NOT NULL CHECK (call_cap BETWEEN 1 AND 2),search_cost integer NOT NULL,detail_cost integer NOT NULL,quota_id uuid,expected_gtin text,store_id text,purpose text NOT NULL DEFAULT 'identify',product_id uuid,
 CONSTRAINT ds_ident_grant_item_id_provider_key UNIQUE (item_id,provider), CONSTRAINT ds_ident_grant_purpose_product CHECK ((purpose='merchant_match')=(product_id IS NOT NULL)));
CREATE TABLE public.ds_ident_attempt(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),grant_id uuid NOT NULL REFERENCES public.ds_ident_grant(id),state text NOT NULL);
CREATE TABLE public.merchant_product_matches(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),merchant_id uuid NOT NULL,product_id uuid NOT NULL,provider text NOT NULL,variant_key text NOT NULL DEFAULT '',merchant_ref text NOT NULL,url text,title text NOT NULL,gtin text NOT NULL,status text NOT NULL DEFAULT 'verified',evidence jsonb NOT NULL,verified_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(merchant_id,product_id,provider));
INSERT INTO public.pe33_budget VALUES(1,true,0,0); INSERT INTO public.pe33_rates VALUES('bluecart_walmart_ca',0);
INSERT INTO public.merchants VALUES('00000000-0000-4000-8000-000000000001','walmart.ca');
INSERT INTO public.products VALUES('00000000-0000-4000-8000-000000000002','0629025350459');
INSERT INTO public.receipts VALUES('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000001',NULL);
INSERT INTO public.receipt_analyses VALUES('00000000-0000-4000-8000-000000000004',true);
INSERT INTO public.receipt_items VALUES('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004','product','00000000-0000-4000-8000-000000000002','629025350459',NULL);
INSERT INTO public.monitoring_quota_periods VALUES('00000000-0000-4000-8000-000000000009',now()-interval '1 day',now()+interval '1 day');
INSERT INTO public.price_watches(receipt_item_id,watch_until) VALUES('00000000-0000-4000-8000-000000000005',current_date+5);
INSERT INTO public.ds_ident_quota VALUES('00000000-0000-4000-8000-000000000006','bluecart','essai',now()-interval '1 hour',now()+interval '1 day',10,0,true);
INSERT INTO public.launch_pilot_control VALUES(true,true,'00000000-0000-4000-8000-000000000006','gratuit');
INSERT INTO public.merchant_product_matches(id,merchant_id,product_id,provider,merchant_ref,title,gtin,evidence) VALUES('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','bluecart_walmart_ca','6000200936574','Produit','0629025350459','{}');
-- Autorisation d'origine, close : c'est elle qui interdisait toute nouvelle autorisation pour la ligne.
INSERT INTO public.ds_ident_grant(item_id,user_id,reference,provider,expires_at,enabled,evidence_ref,rate_cad,credit_cap,call_cap,search_cost,detail_cost,quota_id,expected_gtin,store_id,purpose,product_id)
VALUES('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000009','629025350459','bluecart',now()+interval '1 day',false,'origine',0,3,2,1,1,'00000000-0000-4000-8000-000000000006','00629025350459','1203','merchant_match','00000000-0000-4000-8000-000000000002');
SQL
$P -f "$H/install.sql"
I="'00000000-0000-4000-8000-000000000005'"; open="SELECT public.ds_match_requalify_open($I,'1203')"; n=0
check() { n=$((n+1)); local got; got=$($P -c "$2"); if [ "$got" = "$3" ]; then echo "ok $n - $1"; else echo "ECHEC $n - $1 : attendu [$3], obtenu [$got]"; exit 1; fi; }
check "correspondance vérifiée : rien à requalifier" "$open" not_needed
$P -c "UPDATE public.merchant_product_matches SET status='invalidated',evidence='{\"requalify\":true}'; INSERT INTO public.product_source_lookups VALUES('bluecart_walmart_ca','match:0629025350459',true,'{\"requalify_reasons\":[\"barcode_mismatch\"]}')"
$P -c "UPDATE public.price_watches SET watch_until=current_date-1"; check "surveillance expirée : aucune dépense" "$open" no_open_watch; $P -c "UPDATE public.price_watches SET watch_until=current_date+5"
$P -c "UPDATE public.ds_ident_quota SET enabled=false"; check "enveloppe fermée : refus" "$open" no_envelope; $P -c "UPDATE public.ds_ident_quota SET enabled=true"
$P -c "UPDATE public.pe33_budget SET cap=1"; check "budget non nul : refus" "$open" budget_closed; $P -c "UPDATE public.pe33_budget SET cap=0"
$P -c "UPDATE public.ds_ident_quota SET used=credit_cap"; check "enveloppe pleine : refus" "$open" envelope_full; $P -c "UPDATE public.ds_ident_quota SET used=0"
check "aucune autorisation créée par les refus" "SELECT count(*) FROM public.ds_ident_grant" 1
# Concurrence réelle : 20 sessions simultanées, une seule autorisation.
for k in $(seq 20); do $P -c "$open" > "$D/c$k" & done; wait
check "concurrence : une seule autorisation accordée" "SELECT $(cat "$D"/c* | grep -c '^granted$')" 1
check "concurrence : les autres voient la requalification en cours" "SELECT $(cat "$D"/c* | grep -c '^in_progress$')" 19
check "une seule autorisation ouverte, l'ancienne conservée" "SELECT count(*) FILTER (WHERE enabled)||'/'||count(*) FROM public.ds_ident_grant" 1/2
check "historique : ancienne référence et motif conservés" "SELECT previous->>'merchant_ref'||' '||(reasons->>0)||' '||state FROM public.merchant_match_requalifications" "6000200936574 barcode_mismatch open"
check "plafonds de l'autorisation" "SELECT credit_cap||' '||call_cap||' '||rate_cad||' '||purpose FROM public.ds_ident_grant WHERE enabled" "3 2 0 merchant_match"
$P -c "INSERT INTO public.ds_ident_attempt(grant_id,state) SELECT id,'uncertain' FROM public.ds_ident_grant WHERE enabled"
check "appel incertain : clôture refusée" "SELECT public.ds_match_requalify_settle($I)" in_flight
$P -c "UPDATE public.ds_ident_attempt SET state='settled'; UPDATE public.ds_ident_grant SET enabled=false"
check "identité non reconfirmée : classée non confirmée" "SELECT public.ds_match_requalify_settle($I)" unconfirmed
check "clôture rejouée : sans effet" "SELECT public.ds_match_requalify_settle($I)" none
check "délai minimal : pas de boucle" "$open" too_soon
$P -c "UPDATE public.merchant_match_requalifications SET opened_at=opened_at-interval '13 hours',closed_at=closed_at-interval '13 hours'"
check "deuxième requalification justifiée" "$open" granted
$P -c "UPDATE public.merchant_product_matches SET status='verified',verified_at=clock_timestamp(),merchant_ref='6000999',evidence='{}'; UPDATE public.ds_ident_grant SET enabled=false"
check "identité reconfirmée : requalification confirmée" "SELECT public.ds_match_requalify_settle($I)" confirmed
check "nouvelle référence historisée" "SELECT new_ref FROM public.merchant_match_requalifications WHERE state='confirmed'" 6000999
$P -c "UPDATE public.merchant_product_matches SET status='invalidated',evidence='{\"requalify\":true}'; UPDATE public.merchant_match_requalifications SET opened_at=opened_at-interval '13 hours',closed_at=closed_at-interval '13 hours'"
check "plafond de deux tentatives sur 30 jours" "$open" attempts_exhausted
check "historique complet conservé" "SELECT count(*)||' '||string_agg(state,',' ORDER BY opened_at) FROM public.merchant_match_requalifications" "2 unconfirmed,confirmed"
check "anon sans droit" "SELECT has_function_privilege('anon','public.ds_match_requalify_open(uuid,text)','execute')||' '||has_function_privilege('authenticated','public.ds_match_requalify_settle(uuid)','execute')||' '||has_table_privilege('authenticated','public.merchant_match_requalifications','select')||' '||has_table_privilege('anon','public.merchant_match_requalifications','select')" "false false false false"
if $P -f "$H/rollback.sql" >/dev/null 2>&1; then echo "ECHEC - le retour arrière aurait dû être refusé"; exit 1; else echo "ok $((n+1)) - retour arrière refusé tant que plusieurs autorisations existent"; fi
$P -c "DELETE FROM public.merchant_match_requalifications; DELETE FROM public.ds_ident_attempt; DELETE FROM public.ds_ident_grant WHERE evidence_ref<>'origine'"
$P -f "$H/rollback.sql"
check "retour arrière : contrainte d'origine rétablie, fonctions retirées" "SELECT (SELECT count(*) FROM pg_constraint WHERE conname='ds_ident_grant_item_id_provider_key')||' '||(SELECT count(*) FROM pg_proc WHERE proname LIKE 'ds_match_requalify%')" "1 0"
$P -c "DROP TABLE public.merchant_match_requalifications" ; $P -f "$H/install.sql"
check "réinstallation après retour arrière" "SELECT count(*) FROM pg_proc WHERE proname LIKE 'ds_match_requalify%'" 2
echo "TOUS LES ESSAIS REUSSIS"

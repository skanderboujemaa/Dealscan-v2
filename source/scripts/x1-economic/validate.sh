#!/usr/bin/env bash
set -euo pipefail
: "${PG_CONTAINER:?Missing PG_CONTAINER}"
docker exec "$PG_CONTAINER" createdb -U postgres dealscan_x26
sql() { docker exec -i "$PG_CONTAINER" psql -X -U postgres -d dealscan_x26 -v ON_ERROR_STOP=1 "$@"; }
dir=work/scripts/x1-economic
migration=work/drizzle/migrations/0026_x1_economic_guard.sql
mkdir -p reports/x26-race
sql < "$dir/lab-schema.sql"
sql < "$migration"
sql < "$dir/test.sql"
pids=()
for i in $(seq 1 20); do
 (sql -Atqc "SELECT count(*) FROM public.ds_ident_reserve_bound(md5('grant$i')::uuid,md5('user$i')::uuid,'00036000566178','search',NULL,NULL)" > "reports/x26-race/$i.txt") &
 pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
awk '{a+=($1==1);b+=($1==0)} END {print "accepted",a,"refused",b;exit !(a==1&&b==19)}' reports/x26-race/*.txt
sql < "$dir/after-race.sql"
before=$(sql -Atqc "SELECT count(*)||':'||(SELECT committed FROM public.pe33_budget WHERE id=1) FROM public.ds_ident_attempt")
sql < "$dir/rollback.sql"
sql < "$migration"
after=$(sql -Atqc "SELECT count(*)||':'||(SELECT committed FROM public.pe33_budget WHERE id=1) FROM public.ds_ident_attempt")
test "$before" = "$after"
echo 'PASS: history and budget preserved through reinstall'

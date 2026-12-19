#!/usr/bin/env bash
set -euo pipefail
: "${PG_CONTAINER:?Missing PG_CONTAINER}"
docker exec "$PG_CONTAINER" createdb -U postgres dealscan_x27
sql() { docker exec -i "$PG_CONTAINER" psql -X -U postgres -d dealscan_x27 -v ON_ERROR_STOP=1 "$@"; }
dir=work/scripts/x1-mutualization
migration=work/drizzle/migrations/0027_x1_mutualization_guard.sql
mkdir -p reports/x27-race
sql < "$dir/lab-schema.sql"
sql < "$migration"
sql < "$dir/test.sql"
# Concurrent insert on the existing unique (cycle,collection_key) contract, in fixture.
pids=()
for i in $(seq 1 20); do
 (sql -Atqc "WITH inserted AS (INSERT INTO public.price_collection_tasks VALUES(md5('race-$i')::uuid,current_date,'pe23:race','bluecart_walmart_ca') ON CONFLICT(cycle,collection_key) DO NOTHING RETURNING id) SELECT count(*) FROM inserted" > "reports/x27-race/$i.txt") &
 pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
awk '{a+=($1==1);b+=($1==0)} END {print "unique inserts",a,"deduplicated",b;exit !(a==1&&b==19)}' reports/x27-race/*.txt
sql < "$dir/benchmark.sql"
before=$(sql -Atqc 'SELECT public.ds_x1_mutualization_summary(current_date-1)')
sql < "$dir/rollback.sql"
test "$(sql -Atqc 'SELECT count(*) FROM public.x27_original WHERE digest<>md5(pg_get_functiondef(fn::regprocedure))')" = 0
sql < "$migration"
after=$(sql -Atqc 'SELECT public.ds_x1_mutualization_summary(current_date-1)')
test "$before" = "$after"
echo 'PASS: exact fixture function restoration and accounting preserved after reinstall'

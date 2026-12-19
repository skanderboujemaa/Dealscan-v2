#!/usr/bin/env bash
set -euo pipefail
: "${PG_CONTAINER:?Missing PG_CONTAINER}"
# A separate database ensures old test fixtures cannot affect timings.
sql() { docker exec -i "$PG_CONTAINER" psql -X -U postgres -d dealscan_turbo -v ON_ERROR_STOP=1 "$@"; }
docker exec "$PG_CONTAINER" createdb -U postgres dealscan_turbo
m=work/drizzle/migrations
d=work/scripts/x1-turbo
mkdir -p reports/x241
{
  sed '/^CREATE ROLE /d' work/scripts/resilient-identity/lab-schema.sql | sql
  sql < "$m/0021_resilient_identity_queue.sql"
  sql < work/scripts/x1/lab-schema.sql
  sql < "$m/0022_x1_financial_integrity.sql"
  sql < work/scripts/x1-workers/lab-schema.sql
  sql < "$m/0023_x1_identity_workers.sql"
  sql < "$d/lab-schema.sql"
  sql < "$d/seed.sql"
  sql -c 'ANALYZE public.ds_identity_jobs'
} 2>&1 | tee reports/x241/setup.log
for scale in 10000 100000 1000000; do
  case "$scale" in
    100000) sql -v first=1 -v last=90000 < "$d/history.sql" ;;
    1000000) sql -v first=90001 -v last=990000 < "$d/history.sql" ;;
  esac
  test "$(sql -Atc 'SELECT count(*) FROM ds_identity_jobs')" = "$scale"
  sql < "$d/bench.sql" 2>&1 | tee "reports/x241/0023-$scale.log"
  sql < "$m/0024_x1_turbo_performance.sql" 2>&1 | tee "reports/x241/install-$scale.log"
  sql < "$d/bench.sql" 2>&1 | tee "reports/x241/0024.1-$scale.log"
  test "$(sql -Atc "SELECT count(*) FROM ds_identity_jobs WHERE state='queued'")" = 10000
  if [ "$scale" != 1000000 ]; then sql < "$d/rollback.sql" 2>&1 | tee "reports/x241/rollback-$scale.log"; fi
done
sql < "$d/claim-tests.sql" 2>&1 | tee reports/x241/claim-tests.log
sql < "$d/invariants.sql" 2>&1 | tee reports/x241/invariants.log
start=$(date +%s)
for i in $(seq 1 10); do
  timeout 120s docker exec -i "$PG_CONTAINER" psql -X -q -U postgres -d dealscan_turbo -v ON_ERROR_STOP=1 < "$d/drain.sql" > "reports/x241/drain-$i.csv" 2> "reports/x241/drain-$i.err" || { cat "reports/x241/drain-$i.err"; exit 1; }
  echo "PASS: batch $i committed 1000 claims and finishes"
done
python3 "$d/summarize.py" reports/x241 | tee reports/x241/latency.log
echo "QUEUE_ONLY_WALL_SECONDS=$(( $(date +%s)-start ))" | tee reports/x241/wall.log
sql < "$d/finish.sql" 2>&1 | tee reports/x241/finish.log
# Full row fingerprint in bounded aggregation chunks to prove offline migration preserves data.
state_hash() { sql -Atc "SELECT md5(string_agg(h,'' ORDER BY bucket)) FROM (SELECT left(id::text,3) bucket,md5(string_agg(to_jsonb(j)::text,'' ORDER BY id)) h FROM ds_identity_jobs j GROUP BY 1) s"; }
before=$(state_hash)
sql < "$d/rollback.sql" 2>&1 | tee reports/x241/rollback-final.log
test "$before" = "$(state_hash)"
sql < "$m/0024_x1_turbo_performance.sql" 2>&1 | tee reports/x241/reinstall.log
test "$before" = "$(state_hash)"
echo 'PASS: full queue fingerprint unchanged by downgrade/reinstall' | tee reports/x241/preservation.log

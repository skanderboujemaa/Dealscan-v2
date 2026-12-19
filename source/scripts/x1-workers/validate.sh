#!/usr/bin/env bash
set -euo pipefail
# Invoked from repository root, after hash-checked assembly.
# No external merchant requests: PostgreSQL uses the synthetic net.http_post.
: "${PG_CONTAINER:?Missing PG_CONTAINER}"

(
set -euo pipefail
db="$PG_CONTAINER"
sql() { docker exec -i "$db" psql -X -U postgres -d dealscan_lab -v ON_ERROR_STOP=1 "$@"; }
dir=work/scripts/resilient-identity
migration=work/drizzle/migrations/0021_resilient_identity_queue.sql
sql < "$dir/lab-schema.sql" 2>&1 | tee reports/schema.log
sql < "$migration" 2>&1 | tee reports/migration.log
sql < "$dir/test.sql" 2>&1 | tee reports/sql.log
mkdir -p reports/concurrency
pids=()
for i in $(seq 1 20); do
  (sql -Atc 'SELECT CASE WHEN ds_identity_claim() IS NULL THEN 0 ELSE 1 END' > "reports/concurrency/$i.txt") &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
test "$(grep -l '^1$' reports/concurrency/*.txt | wc -l)" -eq 1
test "$(grep -l '^0$' reports/concurrency/*.txt | wc -l)" -eq 19
sql < "$dir/rollback.sql" 2>&1 | tee reports/rollback.log
sql < "$migration" 2>&1 | tee reports/reinstall.log
sql < "$dir/drain.sql" 2>&1 | tee reports/drain.log

)

(
set -euo pipefail
db="$PG_CONTAINER"
sql() { docker exec -i "$db" psql -X -U postgres -d dealscan_lab -v ON_ERROR_STOP=1 "$@"; }
dir=work/scripts/x1
migration=work/drizzle/migrations/0022_x1_financial_integrity.sql
sql < "$dir/lab-schema.sql" 2>&1 | tee reports/x1-schema.log
sql < "$migration" 2>&1 | tee reports/x1-migration.log
sql < "$dir/test.sql" 2>&1 | tee reports/x1-finance.log
mkdir -p reports/x1-race
# Both transactions compete for the same ticket. Keep the winning lock held briefly.
pids=()
for i in 1 2; do
  (sql -Atq -c "BEGIN; SELECT ds_x1_declare_refund('50000000-0000-0000-0000-00000000000$i','20000000-0000-0000-0000-000000000001',70,false)->>'status'; SELECT pg_sleep(0.5); COMMIT;" > "reports/x1-race/$i.txt") &
  pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
cat reports/x1-race/*.txt
test "$(grep -hcx 'refunded' reports/x1-race/*.txt | awk '{n+=$1} END {print n}')" = 1
test "$(grep -hcx 'amount_too_high' reports/x1-race/*.txt | awk '{n+=$1} END {print n}')" = 1
test "$(sql -Atc "SELECT sum(received_amount)::int FROM refund_opportunities WHERE receipt_id='10000000-0000-0000-0000-000000000001' AND status='refunded'")" = 70
echo 'PASS: concurrent declarations; exactly 70 of 100 recorded' | tee reports/x1-race-result.log
before=$(sql -Atc "SELECT count(*)||':'||sum(received_amount)||':'||(SELECT count(*) FROM audit_log) FROM refund_opportunities WHERE status='refunded'")
sql < "$dir/rollback.sql" 2>&1 | tee reports/x1-rollback.log
sql < "$migration" 2>&1 | tee reports/x1-reinstall.log
after=$(sql -Atc "SELECT count(*)||':'||sum(received_amount)||':'||(SELECT count(*) FROM audit_log) FROM refund_opportunities WHERE status='refunded'")
test "$before" = "$after"
echo 'PASS: financial history preserved through rollback/reinstall' | tee reports/x1-preservation.log

)

# Run 0023 on top of the already-tested 0021 and 0022 database.
db="$PG_CONTAINER"
sql() { docker exec -i "$db" psql -X -U postgres -d dealscan_lab -v ON_ERROR_STOP=1 "$@"; }
dir=work/scripts/x1-workers
migration=work/drizzle/migrations/0023_x1_identity_workers.sql
sql < "$dir/lab-schema.sql" 2>&1 | tee reports/x23-schema.log
sql < "$migration" 2>&1 | tee reports/x23-migration.log
sql < "$dir/test.sql" 2>&1 | tee reports/x23-fence.log
mkdir -p reports/x23-race
pids=()
for i in $(seq 1 20); do
 (sql -Atq -c 'SELECT CASE WHEN ds_x1_identity_claim() IS NULL THEN 0 ELSE 1 END' > "reports/x23-race/$i.txt") &
 pids+=("$!")
done
for pid in "${pids[@]}"; do wait "$pid"; done
awk '{if ($0=="1") ok++; else if ($0=="0") refused++; else bad++} END {print "claims="ok,"refused="refused; exit !(ok==4 && refused==16 && bad==0)}' reports/x23-race/*.txt | tee reports/x23-race-result.log
sql < "$dir/after-race.sql" 2>&1 | tee reports/x23-drain.log
sql < "$dir/load.sql" 2>&1 | tee reports/x23-load.log
# Preserve every job and its state through downgrade/reinstall. No old worker runs during rollback.
state_hash() { sql -Atc "SELECT md5(string_agg((to_jsonb(j)-'lease_merchant_id')::text,',' ORDER BY id)) FROM ds_identity_jobs j"; }
before=$(state_hash)
sql < "$dir/rollback.sql" 2>&1 | tee reports/x23-rollback.log
test "$before" = "$(state_hash)"
sql < "$migration" 2>&1 | tee reports/x23-reinstall.log
test "$before" = "$(state_hash)"
test "$(sql -Atc 'SELECT mode FROM ds_x1_identity_control WHERE singleton')" = paused
echo 'PASS: queue preserved across offline downgrade and reinstall; mode paused' | tee reports/x23-preservation.log

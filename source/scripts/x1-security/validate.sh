#!/usr/bin/env bash
# Dedicated ephemeral runner; no credentials or data from Cloud.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo 'GitHub Actions disposable runner required'; exit 2; }
cd "$(dirname "$0")/../.."
root="$PWD"; reports="$root/../reports/x28"; mkdir -p "$reports"
name="ds-x28-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
network="$name-net"; pg="$name-pg"; rest="$name-rest"
cleanup(){ docker rm -f "$rest" "$pg" >/dev/null 2>&1 || true; docker network rm "$network" >/dev/null 2>&1 || true; }
trap cleanup EXIT
# Never inherit application/provider configuration from the environment.
unset SUPABASE_URL SUPABASE_PUBLISHABLE_KEY SUPABASE_SERVICE_ROLE_KEY SUPABASE_SECRET_KEY VITE_SUPABASE_URL VITE_SUPABASE_PUBLISHABLE_KEY BLUECART_API_KEY SCAVIO_API_KEY SCRAPPA_API_KEY OPENAI_API_KEY PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS
export DEALSCAN_EXTERNAL_SEARCH_ENABLED=false DEALSCAN_MONITORING_PREVIEW=1 DEALSCAN_PE23_COLLECTION_ENABLED=0
export NO_COLOR=1
# This DB intentionally trusts local synthetic connections; bound to runner loopback only.
docker network create "$network" >/dev/null
docker run --rm -d --name "$pg" --network "$network" --network-alias pg -p 127.0.0.1:55439:5432 -e POSTGRES_USER=test_admin -e POSTGRES_DB=dealscan_isolated_test -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17 >/dev/null
sql(){ docker exec -i "$pg" psql -X -h 127.0.0.1 -U test_admin -d dealscan_isolated_test -v ON_ERROR_STOP=1 "$@"; }
for i in $(seq 1 60); do if sql -Atc 'select 1' >/dev/null 2>&1; then break; fi; sleep 1; done
sql -Atc 'select version()' | tee "$reports/postgres-version.log"
sql < scripts/x1-security/fixtures/security-base.sql 2>&1 | tee "$reports/setup.log"
status=0
DEALSCAN_ISOLATED_TEST=1 bun run test src/test/receipt-security.integration.test.ts 2>&1 | tee "$reports/receipt-security.log" || status=1
# Keep the second HTTP test independent even if the Vitest suite fails.
# The historical fixture is idempotent except for its policy; require the existing schema setup.
if sql < scripts/x1-security/fixtures/postgrest-seed.sql 2>&1 | tee "$reports/postgrest-seed.log"; then
  export X1_LAB_JWT_SECRET="$(openssl rand -hex 32)"
  docker run --rm -d --name "$rest" --network "$network" -p 127.0.0.1:55440:3000 \
    -e PGRST_DB_URI='postgresql://authenticator@pg:5432/dealscan_isolated_test' \
    -e PGRST_DB_SCHEMAS='public,storage' -e PGRST_DB_ANON_ROLE=anon \
    -e PGRST_JWT_SECRET="$X1_LAB_JWT_SECRET" postgrest/postgrest:v13.0.8 >/dev/null
  for i in $(seq 1 60); do if curl -fsS http://127.0.0.1:55440/ >/dev/null 2>&1; then break; fi; sleep 1; done
  node scripts/x1-security/postgrest.mjs 2>&1 | tee "$reports/postgrest.log" || status=1
  unset X1_LAB_JWT_SECRET
else status=1; fi
printf '%s\n' 'BLOCKED: six original engine-database.integration tests still need the exact private snapshot and corresponding Cloud schema/ACL. Do not claim full integration certification.' | tee "$reports/remaining.log"
exit "$status"

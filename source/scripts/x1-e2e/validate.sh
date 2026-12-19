#!/usr/bin/env bash
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true ]] || { echo 'Disposable GitHub runner required'; exit 2; }
cd "$(dirname "$0")/../.."
reports="$PWD/../reports/x29"; mkdir -p "$reports"
printf '%s\n' 'ORIGINAL_SIX_TESTS_PENDING=true' 'PRODUCTION_READY=false' 'LIVE_OCR_AND_PROVIDER_TRANSPORT=false' > "$reports/release-gate.log"
name="ds-x29-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
network="$name-net"; pg="$name-pg"; rest="$name-rest"
cleanup(){
  local rc=$?
  trap - EXIT
  # Capture logs even if startup, migration or integration fails. Never dump environment or JWTs.
  for container in "$rest" "$pg"; do
    if docker inspect --format '{{.State.Status}} exit={{.State.ExitCode}}' "$container" > "$reports/${container##*-}-state.log" 2>&1; then
      docker logs --timestamps "$container" 2>&1 | sed "s/${X29_LAB_JWT_SECRET:-DO_NOT_MATCH_X29_SECRET}/[REDACTED]/g" > "$reports/${container##*-}-container.log" || true
    fi
  done
  docker rm -f "$rest" "$pg" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  exit "$rc"
}
trap cleanup EXIT
unset SUPABASE_URL SUPABASE_PUBLISHABLE_KEY SUPABASE_SERVICE_ROLE_KEY SUPABASE_SECRET_KEY VITE_SUPABASE_URL VITE_SUPABASE_PUBLISHABLE_KEY BLUECART_API_KEY SCAVIO_API_KEY SCRAPPA_API_KEY OPENAI_API_KEY PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS
export DEALSCAN_EXTERNAL_SEARCH_ENABLED=false DEALSCAN_MONITORING_PREVIEW=1 DEALSCAN_PE23_COLLECTION_ENABLED=0 NO_COLOR=1
# PostgreSQL is exposed only on loopback. PostgREST also has only a loopback port.
docker network create "$network" >/dev/null
docker run -d --name "$pg" --network "$network" --network-alias pg -p 127.0.0.1:55449:5432 -e POSTGRES_USER=postgres -e POSTGRES_DB=dealscan_x29 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.12 >/dev/null
sql(){ docker exec -i "$pg" psql -X -U postgres -d dealscan_x29 -v ON_ERROR_STOP=1 "$@"; }
for n in $(seq 1 60); do if sql -Atc 'select 1' >/dev/null 2>&1; then break; fi; sleep 1; done
sql -Atc 'select version()' | tee "$reports/postgres-version.log"
sql < scripts/x1-e2e/fixtures/bootstrap.sql 2>&1 | tee "$reports/bootstrap.log"
sql < scripts/x1-e2e/fixtures/dev-public.sql 2>&1 | tee "$reports/restore.log"
sql < scripts/x1-e2e/fixtures/preflight.sql 2>&1 | tee "$reports/preflight.log"
# 0000,0001,0003,0004 public objects already exist in the historical export.
# 0002 is the omitted private schema. Replay 0005 onward, including every X1 SQL patch.
for f in drizzle/migrations/0002_*.sql drizzle/migrations/00{05,06,07,08,09,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,26,27,30}_*.sql; do
  [[ -f "$f" ]] || { echo "Missing migration: $f"; exit 1; }
  echo "REPLAY $(basename "$f")" | tee -a "$reports/replay.log"
  if [[ "$(basename "$f")" == 0030_* ]]; then
    docker exec "$pg" pg_dump -U postgres -d dealscan_x29 --schema-only --schema=public > "$reports/x301-before-schema.sql"
  fi
  case "$(basename "$f")" in
    0022_*|0023_*|0024_*|0026_*|0027_*|0030_*) sql -f - < "$f" 2>&1 | tee "$reports/$(basename "$f").log" ;;
    *) sql --single-transaction -f - < "$f" 2>&1 | tee "$reports/$(basename "$f").log" ;;
  esac
done
sql -c "update public.engine_controls set details=details-'origin';" | tee "$reports/clear-origin.log"
sql -Atc "select count(*) from information_schema.tables where table_schema='public'" | tee "$reports/table-count.log"
# Test the real PostgREST login over TCP after replay. No additional application grants.
sql -c "select rolname,rolcanlogin,rolinherit,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication from pg_roles where rolname='authenticator';" | tee "$reports/authenticator-attributes.log"
sql -Atc "select rolcanlogin and not rolinherit and not rolsuper and not rolbypassrls and not rolcreaterole and not rolcreatedb and not rolreplication from pg_roles where rolname='authenticator'" | tee "$reports/authenticator-guard.log" | grep -qx t
{
  docker exec "$pg" psql -X -h pg -U authenticator -d dealscan_x29 -v ON_ERROR_STOP=1 -Atc 'select current_user' | grep -qx authenticator
  echo 'TCP login as authenticator: PASS'
  for role in anon authenticated service_role; do
    docker exec "$pg" psql -X -h pg -U authenticator -d dealscan_x29 -v ON_ERROR_STOP=1 -Atc "set role $role" -c 'select current_user' | grep -qx "$role"
    echo "SET ROLE $role: PASS"
  done
} 2>&1 | tee "$reports/connection-check.log"
export X29_LAB_JWT_SECRET="$(openssl rand -hex 32)"
docker run -d --name "$rest" --network "$network" -p 127.0.0.1:55450:3000 \
  -e PGRST_DB_URI='postgresql://authenticator@pg:5432/dealscan_x29' \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
  -e PGRST_JWT_SECRET="$X29_LAB_JWT_SECRET" postgrest/postgrest:v13.0.8 >/dev/null
ready=false
for n in $(seq 1 60); do
  code=$(curl --silent --show-error --connect-timeout 2 --max-time 3 -o "$reports/http-last-response.tmp" -w '%{http_code}' http://127.0.0.1:55450/ 2>"$reports/http-last-error.log") || true
  printf 'attempt=%s HTTP=%s\n' "$n" "$code" | tee -a "$reports/readiness.log"
  if [[ "$code" == 200 ]]; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then
  # Keep only a short diagnostic on failure, not a full OpenAPI document.
  if [[ -f "$reports/http-last-response.tmp" ]]; then head -c 4096 "$reports/http-last-response.tmp" > "$reports/http-error-body.log"; fi
  rm -f "$reports/http-last-response.tmp"
  echo 'PostgREST did not become ready; see container and connection logs' >&2
  exit 1
fi
rm -f "$reports/http-last-response.tmp"
# A signed, non-mutating service_role request proves HTTP transport and role switching.
node --input-type=module <<'JS' 2>&1 | tee "$reports/http-service-role.log"
import { createHmac } from 'node:crypto';
const secret = process.env.X29_LAB_JWT_SECRET;
if (!secret || secret.length < 32) throw new Error('Missing isolated secret');
const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
const body = `${encode({alg:'HS256',typ:'JWT'})}.${encode({role:'service_role',exp:Math.floor(Date.now()/1000)+60})}`;
const token = `${body}.${createHmac('sha256',secret).update(body).digest('base64url')}`;
const response = await fetch('http://127.0.0.1:55450/receipts?select=id&limit=0', {headers:{Authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(10000)});
console.log('Signed service_role HTTP status:',response.status);
if (!response.ok) throw new Error('Signed read failed; inspect PostgREST logs');
const rows = await response.json();
if (!Array.isArray(rows) || rows.length !== 0) throw new Error('Unexpected response to empty read');
console.log('Signed read: PASS');
JS
# Reports contain synthetic data only; never log JWT secrets.
DEALSCAN_X29_ISOLATED=1 DEALSCAN_X30_RELEASE=1 bun run test src/test/x1-e2e.integration.test.ts 2>&1 | tee "$reports/e2e.log"
sql < scripts/x1-release/acl.sql 2>&1 | tee "$reports/x30-acl.log"
sql < scripts/x1-release/acl-hardening-check.sql 2>&1 | tee "$reports/x301-acl.log"
# Operational diagnostic on the synthetic replay only; false gates require review, never auto-fix.
sql < scripts/x1-operational/dev-preflight.sql 2>&1 | tee "$reports/x32-lab-preflight.log"
printf '%s\n' 'MODERN_SYNTHETIC_SETTLED_DISPATCH=true' 'HISTORICAL_PUBLIC_SCHEMA_REPLAY=true' 'SYNTHETIC_RECEIPT_ONLY=true' 'LIVE_OCR_AND_PROVIDER_TRANSPORT=false' 'ORIGINAL_SIX_TESTS_PENDING=true' 'PRODUCTION_READY=false' | tee "$reports/release-gate.log"

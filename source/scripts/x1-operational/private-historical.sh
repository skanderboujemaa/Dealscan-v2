#!/usr/bin/env bash
# Private computer only. Never upload the input or outputs to GitHub. No supplier access.
set -euo pipefail
umask 077
[[ "${GITHUB_ACTIONS:-}" != true && "${CI:-}" != true ]] || { echo 'Private workstation required'; exit 2; }
[[ $# == 5 ]] || { echo 'Usage: private-historical.sh SNAPSHOT_JSON REVIEWED_SHA256 SCHEMA_SQL REVIEWED_SCHEMA_SHA256 NEW_PRIVATE_REPORT_DIR'; exit 2; }
[[ "${DEALSCAN_PRIVATE_FIXTURE_REVIEWED:-}" == YES ]] || { echo 'Privacy and schema review required before execution'; exit 2; }
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
snap="$(realpath "$1")"; snap_sha="$2"; schema="$(realpath "$3")"; schema_sha="$4"
[[ -f "$snap" && -f "$schema" && "$schema_sha" =~ ^[a-f0-9]{64}$ ]] || exit 2
[[ "$(sha256sum "$schema" | cut -d' ' -f1)" == "$schema_sha" ]] || { echo 'Schema hash mismatch'; exit 2; }
out="$(realpath -m "$5")"
for p in "$snap" "$schema" "$out"; do
  [[ "$p" != "$root" && "$p" != "$root/"* ]] || { echo 'Keep private inputs and outputs outside candidate'; exit 2; }
done
[[ ! -e "$out" ]] || { echo 'Choose a new private output directory'; exit 2; }
for cmd in docker node openssl python3; do command -v "$cmd" >/dev/null || { echo 'Missing required local tools'; exit 2; }; done
docker info >/dev/null 2>&1 || { echo 'Docker unavailable'; exit 2; }
node "$root/scripts/x1-operational/snapshot-guard.mjs" "$snap" "$snap_sha"
(cd "$root" && sha256sum -c X1_RELEASE_SHA256.txt >/dev/null)
mkdir -m 700 -p "$out"
tmp="$(mktemp -d)"
token="$(openssl rand -hex 8)"
pg="ds-x32-private-${token}-pg"; rest="ds-x32-private-${token}-rest"; app="ds-x32-private-${token}-test"; image="ds-x32-private:${token}"
cleanup() {
  rc=$?; trap - EXIT
  for c in "$rest" "$pg"; do
    docker logs "$c" > "$out/${c##*-}.private.log" 2>&1 || true
  done
  docker rm -f -v "$app" "$rest" "$pg" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf "$tmp"
  if [[ "$rc" != 0 ]]; then echo 'Private historical validation NOT PASSED. Review local logs only.'; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -m 700 "$tmp/build" "$tmp/fixture"
cp "$snap" "$tmp/fixture/snapshot.json"
cp "$schema" "$tmp/schema.sql"
node "$root/scripts/x1-operational/snapshot-guard.mjs" "$tmp/fixture/snapshot.json" "$snap_sha"
[[ "$(sha256sum "$tmp/schema.sql" | cut -d' ' -f1)" == "$schema_sha" ]] || exit 2
# Only manifest-listed files enter the build context. No snapshot, schema, host env or keys.
python3 - "$root" "$tmp/build" <<'PY'
import pathlib,sys,shutil
root=pathlib.Path(sys.argv[1]); dest=pathlib.Path(sys.argv[2])
for line in (root/'X1_RELEASE_SHA256.txt').read_text().splitlines():
    _, name=line.split('  ',1)
    rel=pathlib.Path(name)
    assert not rel.is_absolute() and '..' not in rel.parts
    source=root/rel
    assert source.is_file() and not source.is_symlink()
    target=dest/rel; target.parent.mkdir(parents=True,exist_ok=True); shutil.copyfile(source,target)
PY
docker build -f "$tmp/build/scripts/x1-operational/Dockerfile.private" -t "$image" "$tmp/build" > "$out/build.private.log" 2>&1
# Pull images before private input, then share a network-none namespace (loopback only).
docker pull postgres:17.12 > "$out/pull-postgres.private.log" 2>&1
docker pull postgrest/postgrest:v13.0.8 > "$out/pull-postgrest.private.log" 2>&1
docker run -d --name "$pg" --network none -e POSTGRES_USER=postgres -e POSTGRES_DB=dealscan_isolated_test -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17.12 -c port=55439 > /dev/null
[[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$pg")" == none ]]
sql(){ docker exec -i "$pg" psql -X -h 127.0.0.1 -U postgres -p 55439 -d dealscan_isolated_test -v ON_ERROR_STOP=1 "$@"; }
for i in $(seq 1 60); do if sql -Atc 'select 1' >/dev/null 2>&1; then break; fi; sleep 1; done
[[ "$(sql -Atc 'select current_database()')" == dealscan_isolated_test ]]
sql < "$root/scripts/x1-e2e/fixtures/bootstrap.sql" > "$out/bootstrap.private.log" 2>&1
# Reviewed historical public schema only. No real DB endpoint, no customer data dump SQL.
# Do not weaken RLS or substitute modern schema to force historical tests to pass.
sql < "$tmp/schema.sql" > "$out/schema.private.log" 2>&1
sql < "$root/scripts/x1-e2e/fixtures/preflight.sql" > "$out/protection.private.log" 2>&1
# The original test's privileged connection is only within this disposable database.
sql -c 'CREATE ROLE test_admin LOGIN SUPERUSER' > "$out/local-role.private.log" 2>&1
openssl rand -hex 32 | tr -d '\n' > "$tmp/fixture/jwt-key"
jwt="$(cat "$tmp/fixture/jwt-key")"
docker run -d --name "$rest" --network "container:$pg" \
  -e PGRST_DB_URI='postgresql://authenticator@127.0.0.1:55439/dealscan_isolated_test' \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_SERVER_PORT=55440 -e PGRST_SERVER_HOST=127.0.0.1 \
  -e PGRST_JWT_SECRET="$jwt" postgrest/postgrest:v13.0.8 > /dev/null
unset jwt
ready=false
for i in $(seq 1 60); do
  if docker run --rm --network "container:$pg" "$image" node -e 'fetch("http://127.0.0.1:55440/",{signal:AbortSignal.timeout(2000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))' >/dev/null 2>&1; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || { echo 'Private local PostgREST not ready'; exit 2; }
# Host env variables are NOT forwarded. No host network, no published ports, no Docker socket.
docker run --rm --name "$app" --network "container:$pg" --mount "type=bind,source=$tmp/fixture,target=/tmp/dealscan-integration,readonly" \
  -e DEALSCAN_ISOLATED_TEST=1 -e DEALSCAN_EXTERNAL_SEARCH_ENABLED=false -e DEALSCAN_MONITORING_PREVIEW=1 -e DEALSCAN_PE23_COLLECTION_ENABLED=0 -e NO_COLOR=1 \
  "$image" bun run test src/test/engine-database.integration.test.ts > "$out/historical.private.log" 2>&1
# Only report success if the test runner shows all six executed (not skipped).
grep -Eq 'Tests[[:space:]]+6 passed \(6\)' "$out/historical.private.log"
printf '%s\n' 'ORIGINAL_SIX_TESTS_PASSED=true' 'LIVE_OCR_AND_PROVIDER_TRANSPORT=false' 'DEV_ROLLBACK_NOT_TESTED=true' 'PRODUCTION_READY=false' > "$out/gates.private.log"
echo 'Original six historical tests passed in private isolated lab. Keep logs private. Production readiness remains false.'

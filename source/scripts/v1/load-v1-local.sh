#!/usr/bin/env bash
# Équivalent Linux/macOS de load-v1-local.ps1 (base Supabase locale jetable uniquement).
set -euo pipefail
cd "$(dirname "$0")/../.."
db=$(docker ps --filter 'name=supabase_db_' --format '{{.Names}}' | head -1)
[ -n "$db" ] || { echo "Base locale introuvable : lancez d'abord supabase start." >&2; exit 1; }
run() { docker cp "$1" "$db:/tmp/dealscan-v1.sql" && docker exec -e 'PGOPTIONS=-c client_min_messages=warning' "$db" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -f /tmp/dealscan-v1.sql >/dev/null && echo "OK  $1"; }
for m in 0001_v1_core 0002_v1_privacy 0003_v1_online_prices 0004_v1_receipt_analysis 0005_v1_refund_declaration 0006_v1_refund_reminder 0007_v1_store_only_reminder 0008_v1_optional_proof; do run "db/v1/migrations/$m.sql"; done
seed=$(mktemp --suffix=.sql)
bun scripts/v1/build-local-seed.ts "$seed"
run "$seed"
rm -f "$seed"
echo "Base V1 locale prete. Comptes : demo.fr@example.test / demo.en@example.test (mot de passe : demo-dealscan-local)"

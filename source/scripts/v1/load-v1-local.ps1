# DealScan V1 : installe le schéma V1 compact dans la base Supabase LOCALE (Docker, 127.0.0.1) et charge
# Best Buy, sa politique CA V4 et deux comptes fictifs. BASE JETABLE UNIQUEMENT.
# Préalable : `npx supabase@3.7.0 start` puis `npx supabase@3.7.0 db reset` (base vide), lancés depuis le dossier source.
# Aucun appel externe. Compatible Windows PowerShell 5.1 et PowerShell 7.

$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot '..\..')

$db = docker ps --filter 'name=supabase_db_' --format '{{.Names}}' | Select-Object -First 1
if (-not $db) { Write-Error "Base locale introuvable : lancez d'abord 'npx supabase@3.7.0 start'."; exit 1 }
Write-Host "Base locale : $db"

function Invoke-LocalSql([string]$File) {
  docker cp $File "${db}:/tmp/dealscan-v1.sql"
  if ($LASTEXITCODE -ne 0) { Write-Error "Copie impossible : $File"; exit 1 }
  docker exec -e 'PGOPTIONS=-c client_min_messages=warning' $db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -f /tmp/dealscan-v1.sql | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Error "Echec : $File (rien d'autre n'a ete applique ensuite). Pour recommencer : npx supabase@3.7.0 db reset"; exit 1 }
  Write-Host "OK  $File"
}

foreach ($m in @('0001_v1_core', '0002_v1_privacy', '0003_v1_online_prices', '0004_v1_receipt_analysis', '0005_v1_refund_declaration', '0006_v1_refund_reminder', '0007_v1_store_only_reminder', '0008_v1_optional_proof', '0009_v1_price_protect', '0010_v1_ocr_checks', '0011_v1_admin_queue_scheduler')) { Invoke-LocalSql "db/v1/migrations/$m.sql" }

$seed = Join-Path ([System.IO.Path]::GetTempPath()) 'dealscan-v1-seed.sql'
bun scripts/v1/build-local-seed.ts $seed
if ($LASTEXITCODE -ne 0) { Write-Error 'Données de départ refusées.'; exit 1 }
Invoke-LocalSql $seed
Remove-Item $seed

Write-Host ''
Write-Host 'Base V1 locale prete.'
Write-Host '  Comptes fictifs : demo.fr@example.test et demo.en@example.test (mot de passe : demo-dealscan-local)'
Write-Host '  Verifier : http://127.0.0.1:54323 (Supabase Studio), tables merchants, policies, profiles'

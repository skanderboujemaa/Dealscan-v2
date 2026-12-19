# DealScan : charge le schema dans la base Supabase LOCALE (Docker, 127.0.0.1).
# BASE JETABLE UNIQUEMENT. Ne touche jamais une base hebergee : le script ne parle qu'au conteneur supabase_db_* local.
# Prealable : `npx supabase@3.7.0 start` lance depuis le dossier source.
# Compatible Windows PowerShell 5.1 et PowerShell 7. Aucun appel a un fournisseur externe.
# Pour recommencer : `npx supabase@3.7.0 db reset`, puis relancer ce script.

$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot '..\..')

$db = docker ps --filter 'name=supabase_db_' --format '{{.Names}}' | Select-Object -First 1
if (-not $db) { Write-Error "Base locale introuvable : lancez d'abord 'npx supabase@3.7.0 start'."; exit 1 }
Write-Host "Base locale : $db"

function Invoke-LocalSql([string]$File, [switch]$Single, [switch]$StripSupabaseAdmin) {
  docker cp $File "${db}:/tmp/dealscan-load.sql"
  if ($LASTEXITCODE -ne 0) { Write-Error "Copie impossible : $File"; exit 1 }
  if ($StripSupabaseAdmin) {
    # Les droits par defaut du role supabase_admin ne peuvent pas etre modifies en local (export historique).
    docker exec $db sh -c "grep -v 'FOR ROLE supabase_admin' /tmp/dealscan-load.sql > /tmp/dealscan-load2.sql && mv /tmp/dealscan-load2.sql /tmp/dealscan-load.sql"
  }
  $opts = @('-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q')
  if ($Single) { $opts += '--single-transaction' }
  docker exec -e 'PGOPTIONS=-c client_min_messages=warning' $db psql @opts -f /tmp/dealscan-load.sql | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Error "Echec : $File (rien d'autre n'a ete applique ensuite)"; exit 1 }
  Write-Host "OK  $File"
}

Invoke-LocalSql 'scripts/local-db/prepare.sql'
Invoke-LocalSql 'scripts/x1-e2e/fixtures/dev-public.sql' -StripSupabaseAdmin
Invoke-LocalSql 'scripts/x1-e2e/fixtures/preflight.sql'

# Meme ordre que scripts/x1-e2e/validate.sh (0000, 0001, 0003, 0004 sont deja dans l'export), puis 0033 et 0034.
$noTransaction = @('0022', '0023', '0024', '0026', '0027', '0030', '0033', '0034')
foreach ($n in @('0002', '0005', '0006', '0007', '0008', '0009', '0010', '0011', '0012', '0013', '0014', '0015', '0016', '0017',
                 '0018', '0019', '0020', '0021', '0022', '0023', '0024', '0026', '0027', '0030', '0033', '0034')) {
  $file = Get-ChildItem "drizzle/migrations/${n}_*.sql" | Select-Object -First 1
  if (-not $file) { Write-Error "Migration manquante : $n"; exit 1 }
  $rel = "drizzle/migrations/$($file.Name)"
  if ($noTransaction -contains $n) { Invoke-LocalSql $rel } else { Invoke-LocalSql $rel -Single }
}

Invoke-LocalSql 'scripts/local-db/finish.sql'

# Bibliotheque CA V4 : admissibilite automatique toujours desactivee a l'import.
$policies = Join-Path ([System.IO.Path]::GetTempPath()) 'dealscan-ca-v4.sql'
bun scripts/policies/import-library.ts data/policies/DealScan_CA_V4.json --out $policies
if ($LASTEXITCODE -ne 0) { Write-Error 'Import des politiques refuse.'; exit 1 }
Invoke-LocalSql $policies
Remove-Item $policies

Write-Host 'Base locale prete. Lancez maintenant : bun run dev'

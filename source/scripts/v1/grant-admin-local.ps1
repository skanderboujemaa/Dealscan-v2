# DealScan V1 : donne (ou retire) le rôle ADMIN à UN compte de la base Supabase LOCALE (Docker). BASE JETABLE UNIQUEMENT.
# Le rôle n'est jamais donné par défaut : il faut nommer le compte. Exemple, depuis le dossier Dealscan-v2 :
#   .\source\scripts\v1\grant-admin-local.ps1 -Email demo.fr@example.test
#   .\source\scripts\v1\grant-admin-local.ps1 -Email demo.fr@example.test -Revoke
# Aucun appel externe. Compatible Windows PowerShell 5.1 et PowerShell 7.
param(
  [Parameter(Mandatory = $true)][string]$Email,
  [switch]$Revoke
)
$ErrorActionPreference = 'Continue'
if ($Email -notmatch '^[^\s@''";\\]+@[^\s@''";\\]+\.[A-Za-z]{2,}$') { Write-Error "Adresse refusée : $Email"; exit 1 }
$db = docker ps --filter 'name=supabase_db_' --format '{{.Names}}' | Select-Object -First 1
if (-not $db) { Write-Error "Base locale introuvable : lancez d'abord 'npx.cmd supabase@3.7.0 start --workdir source'."; exit 1 }
$flag = if ($Revoke) { 'false' } else { 'true' }
$sql = "UPDATE public.profiles p SET is_admin = $flag FROM auth.users u WHERE u.id = p.id AND lower(u.email) = lower(:'email') RETURNING u.email;"
# Le SQL passe par l'entrée standard : psql y remplace :'email' par une valeur citée (aucune concaténation).
$out = $sql | docker exec -i $db psql -U postgres -d postgres -v ON_ERROR_STOP=1 -v "email=$Email" -tA -q
if ($LASTEXITCODE -ne 0) { Write-Error "Echec. La base a-t-elle 0011 ? (db reset puis load-v1-local.ps1)"; exit 1 }
if (-not $out) { Write-Error "Aucun compte local avec l'adresse $Email."; exit 1 }
if ($Revoke) { Write-Host "Rôle admin retiré : $Email" } else { Write-Host "Rôle admin donné : $Email. Ouvrez Profil, puis « File À corriger (admin) »." }

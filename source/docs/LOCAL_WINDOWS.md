# Lancer DealScan sur Windows (base locale, sans clé réelle)

Tout tourne sur votre ordinateur : une base Supabase locale dans Docker (jetable), l'app en mode développement.
Aucune vraie clé, aucun fournisseur payant, workers en pause. Les clés utilisées sont les clés de démonstration
que Supabase génère pour la base locale ; elles ne donnent accès à rien d'autre.

Ouvrez **PowerShell** (menu Démarrer → « PowerShell »). Tapez chaque commande seule, puis Entrée.

## 1. Installer les outils (une seule fois)

Git :

```powershell
winget install --id Git.Git -e
```

Node.js (version LTS) :

```powershell
winget install --id OpenJS.NodeJS.LTS -e
```

Bun :

```powershell
powershell -c "irm bun.sh/install.ps1 | iex"
```

Docker Desktop (il demandera peut-être d'activer WSL 2 et de redémarrer l'ordinateur) :

```powershell
winget install --id Docker.DockerDesktop -e
```

Ouvrez ensuite Docker Desktop et attendez « Engine running » en bas à gauche.
**Fermez puis rouvrez PowerShell** pour que les nouveaux outils soient trouvés. Vérifiez :

```powershell
git --version
```

```powershell
node -v
```

```powershell
bun -v
```

```powershell
docker version
```

## 2. Récupérer le code (une seule fois)

```powershell
cd $HOME
```

Le dépôt est privé : Git ouvrira le navigateur pour vous connecter à GitHub.

```powershell
git clone -b v2 https://github.com/skanderboujemaa/dealscan-v2.git
```

```powershell
cd dealscan-v2\source
```

```powershell
bun install
```

## 3. Démarrer la base locale

Docker Desktop doit être ouvert. Le premier lancement télécharge les images (plusieurs minutes).

```powershell
npx supabase@3.7.0 start -x vector,logflare,studio,imgproxy,mailpit,realtime,edge-runtime,supavisor,postgres-meta
```

Affichez ensuite l'adresse et les deux clés locales dont vous aurez besoin (`API_URL`, `ANON_KEY`,
`SERVICE_ROLE_KEY`) :

```powershell
npx supabase@3.7.0 status -o env
```

## 4. Charger le schéma, les migrations et les politiques CA V4

Si PowerShell refuse d'exécuter un script, autorisez-le pour cette fenêtre seulement :

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

```powershell
.\scripts\local-db\load-local.ps1
```

Le script parle uniquement au conteneur Docker local `supabase_db_*`. Il applique l'export historique, les
migrations dans l'ordre du dépôt (y compris 0033, manuelle, et 0034 : la base locale est jetable), crée le
stockage des tickets et importe les 43 politiques CA V4 (admissibilité automatique désactivée).
Il doit finir par `Base locale prete`. Il refuse de tourner deux fois sur la même base : pour recommencer à zéro,

```powershell
npx supabase@3.7.0 db reset
```

puis relancez `.\scripts\local-db\load-local.ps1`.

## 5. Créer `.env.local`

```powershell
Copy-Item .env.example .env.local
```

```powershell
notepad .env.local
```

Remplissez seulement ces lignes (valeurs affichées à l'étape 3, sans les guillemets), enregistrez et fermez :

```
SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_URL=http://127.0.0.1:54321
SUPABASE_PUBLISHABLE_KEY=<valeur de ANON_KEY>
VITE_SUPABASE_PUBLISHABLE_KEY=<valeur de ANON_KEY>
SUPABASE_SERVICE_ROLE_KEY=<valeur de SERVICE_ROLE_KEY>
```

Laissez **vides** toutes les clés de fournisseurs (`LOVABLE_API_KEY`, `BLUECART_API_KEY`, `SCAVIO_API_KEY`,
`DATAFORSEO_*`) et gardez les interrupteurs de sécurité tels quels (`...ENABLED=false` ou `0`).
`.env.local` est ignoré par git : il ne doit jamais être commité.

## 6. Lancer l'app

```powershell
bun run dev
```

Ouvrez http://localhost:8080 (ou l'adresse affichée par la commande). Le premier chargement peut prendre ~30 s.
Créez un compte avec un courriel inventé (ex. `test@example.test`) : en local, aucun courriel n'est envoyé
et le compte est actif tout de suite.

À tester : Accueil (états vides), Scanner (le ticket reste « En attente d'analyse » : OCR et workers sont
fermés), Politiques (43 enseignes), Profil (FR/EN).

## Arrêter

Dans la fenêtre de l'app : `Ctrl + C`. Puis la base :

```powershell
npx supabase@3.7.0 stop
```

Pour la relancer un autre jour : `npx supabase@3.7.0 start ...` (étape 3) puis `bun run dev`. Les données locales
sont conservées tant que vous ne faites pas `db reset`.

## En cas de problème

- `docker` introuvable ou erreur de connexion : ouvrez Docker Desktop et attendez « Engine running ».
- Port déjà utilisé (54321, 54322) : `npx supabase@3.7.0 stop`, puis relancez.
- `Refused: public schema already has tables` : la base est déjà chargée ; faites `db reset` pour recommencer.
- Page « Unauthorized » : vérifiez les deux clés dans `.env.local`, puis relancez `bun run dev`.

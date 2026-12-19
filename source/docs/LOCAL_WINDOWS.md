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

Le dépôt force les fins de ligne LF (`.gitattributes`), même si Git est réglé avec `core.autocrlf=true`
(réglage par défaut de Git et de GitHub Desktop sur Windows). Rien à configurer pour un nouveau clone.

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

## Déjà cloné avant le correctif des fins de ligne

Symptôme : `bun install` échoue au postinstall avec `AssertionError: historical lock altered`
(valeur `actual: 44da4ae1…`). Cause : Git a extrait les fichiers en CRLF ; le fichier verrouillé
`scripts/x1-release/bun-0030-3.lock` n'a alors plus le même hash.

Enregistrez ou commitez d'abord vos modifications en cours : la dernière commande remet les fichiers suivis
dans l'état du dépôt (`.env.local`, ignoré par git, n'est pas touché). Dans PowerShell, à la racine du clone
(le dossier `dealscan-v2`, pas `source`) :

```powershell
cd $HOME\dealscan-v2
```

```powershell
git status
```

(doit afficher « nothing to commit, working tree clean » ; sinon, commitez ou mettez de côté vos changements)

```powershell
git pull origin v2
```

```powershell
git rm --cached -r -q .
```

```powershell
git reset --hard
```

Vérification : la commande suivante ne doit rien afficher (aucun fichier en CRLF dans la copie de travail).

```powershell
git ls-files --eol | Select-String "w/crlf"
```

Puis, dans `source` :

```powershell
cd source
```

```powershell
bun install --frozen-lockfile
```

Avec GitHub Desktop : faites d'abord « Fetch origin » puis « Pull origin », et tapez les commandes
`git rm` et `git reset` dans PowerShell (menu Repository → Open in Command Prompt / PowerShell).

Ce n'est plus bloquant même sans ces commandes : la vérification ignore maintenant les CRLF ajoutés par Git
(elle compare le contenu en LF, et la valeur attendue n'a pas changé). Les commandes restent utiles pour que
tous les fichiers aient exactement les mêmes octets que le dépôt.

Si le postinstall échoue pour une autre raison, en dépannage local seulement :

```powershell
bun install --frozen-lockfile --ignore-scripts
```

Cette option saute aussi les scripts des dépendances ; `bun run dev` marche quand même, et `bun run build`
relance la même vérification (rien n'est désactivé pour le build ni pour la CI). Ne l'utilisez pas pour
préparer une version.

## En cas de problème

- `docker` introuvable ou erreur de connexion : ouvrez Docker Desktop et attendez « Engine running ».
- Port déjà utilisé (54321, 54322) : `npx supabase@3.7.0 stop`, puis relancez.
- `Refused: public schema already has tables` : la base est déjà chargée ; faites `db reset` pour recommencer.
- Page « Unauthorized » : vérifiez les deux clés dans `.env.local`, puis relancez `bun run dev`.

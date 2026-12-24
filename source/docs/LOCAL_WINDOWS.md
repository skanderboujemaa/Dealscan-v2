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

Laissez **vides** toutes les clés de fournisseurs (`ANTHROPIC_API_KEY`, `LOVABLE_API_KEY`, `BLUECART_API_KEY`, `SCAVIO_API_KEY`,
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
fermés, voir « Lecture OCR des tickets »), Politiques (43 enseignes), Profil (FR/EN).

## Lecture OCR des tickets (état actuel)

**Il n'existe aujourd'hui aucun OCR gratuit dans l'app.** Le moteur branché est l'**API Anthropic** (Claude avec
vision), appelée directement en HTTP, sans SDK (`src/lib/receipt-ocr-anthropic.ts` et
`src/lib/receipt-ocr.server.ts`). Lovable n'est plus utilisé pour la lecture des tickets.

- Clé : `ANTHROPIC_API_KEY` (vide par défaut ; vide = lecture refusée avant tout envoi ou appel).
- Modèle : `DEALSCAN_RECEIPT_OCR_MODEL` = `claude-sonnet-5-5` (défaut si vide) ou `claude-haiku-5-5`.
  Opus est exclu (décision du 19 déc. 2026). Toute autre valeur est refusée.
- Chaque lecture est **payante** (facturation au jeton par Anthropic). Ordre de grandeur estimé, non vérifié :
  quelques milliers de jetons par ticket, soit quelques centimes avec Sonnet 5.5 et bien moins avec
  Haiku 5.5. Une lecture = un seul appel, sans nouvelle tentative automatique.
- Tesseract n'est utilisé nulle part.

En local, sans clé :

- le ticket est bien envoyé (photo dans le stockage local, ligne dans `receipts`) ;
- aucun worker ne le lit : la base locale n'a pas de réglage `receipt_worker` ni d'adresse de réveil,
  donc rien n'est appelé et rien n'est facturé ;
- dans **Mes tickets**, le ticket reste « Enseigne à identifier · En attente d'analyse ». C'est normal.

### Tester avec UN ticket fictif (sans OCR)

1. Utilisez une image fictive (JPEG, PNG, WebP ou PDF, sans données réelles ; pas de HEIC).
2. Onglet **Scanner** → « Télécharger un ticket » → choisir le fichier → **Confirmer**.
3. Résultat attendu : l'app ouvre **Mes tickets** et affiche le ticket « En attente d'analyse ».
   Un second envoi du même fichier affiche « Ce ticket est déjà enregistré. » (non testé ici).

### Ce qu'on verra quand la lecture sera activée (pas encore)

Statut **« Lecture terminée »** (ou « Lecture à vérifier » si le total ne se recoupe pas), nom de l'enseigne,
date d'achat, total, et les lignes du ticket dans sa fiche. En cas d'échec : « Lecture impossible » avec le motif.

### Activation payante : NE RIEN FAIRE sans accord écrit

Étapes prévues, à faire seulement après accord écrit. Mode « OCR seul » : le passage n'exécute que la lecture ;
collecte, pilote, workers, BlueCart, Scavio et DataForSEO restent fermés.

1. **Créer la clé** (Console Anthropic, compte distinct de claude.ai) :
   - ouvrir https://platform.claude.com et se connecter ;
   - **Settings → Billing** : ajouter un moyen de paiement ou des crédits ; puis **Settings → Limits** :
     fixer une **limite de dépense mensuelle** basse (ex. 5 $) ;
   - **Settings → API Keys → Create Key**, nommer la clé `dealscan-local`, copier la valeur (affichée une
     seule fois).
   - La clé ne va **que** dans `.env.local` : jamais dans le chat, jamais dans git, jamais dans `.env.example`.
2. **Plafond** avant tout : une lecture par jour au maximum sur la base locale.

```powershell
docker exec supabase_db_fzhjuhrndumwnuibyybj psql -U postgres -c "update public.ocr_reservation_budget set daily_limit = 1"
```

3. Dans `.env.local` (avec Bloc-notes) :

```text
ANTHROPIC_API_KEY=<collez votre clé ici>
DEALSCAN_RECEIPT_OCR_MODEL=claude-haiku-5-5
DEALSCAN_MONITORING_PREVIEW=1
DEALSCAN_DEV_OCR_ONLY=1
DEALSCAN_DEV_OCR_BILLING_APPROVED=1
```

   Laisser vides `DEALSCAN_MONITORING_PREVIEW_USER`, `DEALSCAN_LAUNCH_PILOT_TICK`, `DEALSCAN_DEV_IDENT_BLUECART`
   et toutes les autres clés de fournisseurs. Arrêter puis relancer `bun run dev`.
4. Envoyer **un seul** ticket fictif (section ci-dessus), puis lancer sa lecture à la main
   (jeton à usage unique, valable 10 minutes) :

```powershell
$token = docker exec supabase_db_fzhjuhrndumwnuibyybj psql -U postgres -Atc "insert into public.job_wakeups default values returning token"
```

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:8080/api/public/jobs/process-receipts -ContentType "application/json" -Body ('{"token":"' + $token.Trim() + '"}')
```

5. Vérifier dans **Mes tickets** (« Lecture terminée », « Lecture à vérifier » ou « Lecture impossible »).
6. Tout refermer : dans `.env.local`, remettre à vide `ANTHROPIC_API_KEY`, `DEALSCAN_MONITORING_PREVIEW`,
   `DEALSCAN_DEV_OCR_ONLY` et `DEALSCAN_DEV_OCR_BILLING_APPROVED`, puis relancer `bun run dev`.
   Si la clé n'est plus utile : Console → API Keys → la désactiver.

En cas d'erreur de paiement, de clé refusée ou de clé vide, le ticket est remis en file et le worker se met en
pause (aucune nouvelle tentative) ; en cas de limite de débit, le ticket est reporté.

Ces étapes 1 à 6 n'ont pas encore été testées (aucune clé utilisée).

## V1 — base locale compacte (phases 1 à 7 et 6a : socle, tickets, relevé de prix simulé, Wallet, politiques, Price Protect simulé, contrôles OCR)

La V1 utilise **sa propre base** : ses tables portent les mêmes noms que l'ancien moteur. `db reset` **efface toute
la base locale** (ancien moteur compris) ; pour revenir à l'ancien moteur : `db reset`, puis `load-local.ps1`.

Depuis le dossier `Dealscan-v2` (Windows PowerShell 5.1) :

```powershell
npx.cmd supabase@3.7.0 start --workdir source -x vector,logflare,imgproxy,mailpit,realtime,edge-runtime,supavisor
```

```powershell
npx.cmd supabase@3.7.0 db reset --workdir source
```

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

```powershell
.\source\scripts\v1\load-v1-local.ps1
```

Le script applique 0001 à 0011, puis charge Best Buy, sa politique CA V4 (admissibilité automatique désactivée) et
deux comptes **fictifs** : `demo.fr@example.test` et `demo.en@example.test`, mot de passe `demo-dealscan-local`.
Il refuse une base non vide et une base qui contient un compte réel.

`.env.local` (dans `source`) : les 5 lignes Supabase de l'étape 5, plus

```
DEALSCAN_DATA_MODEL=v1
DEALSCAN_V1_SIMULATION=true
```

La simulation est refusée si l'adresse Supabase n'est pas `http://127.0.0.1` ou `localhost`, et en production.
Sans `DEALSCAN_DATA_MODEL=v1`, l'app reste sur l'ancien moteur (gelé).

**À voir dans le navigateur** (http://localhost:8080, compte `demo.fr@example.test`) :
- Scanner → envoyer n'importe quelle image JPEG/PNG (HEIC refusé en V1) → « Ticket reçu et lu (lecture simulée) » ;
- Mes tickets → Best Buy, achat il y a 3 jours, 863,41 $, 4 articles, 3 surveillés, badge « Lecture simulée — ticket fictif » ;
- Détail → politique CA V4 : 30 jours, 60 pour les membres (statut inconnu → « à confirmer »), surveillance jusqu'au
  délai de 60 jours ; le sac sans SKU n'est pas surveillé ; « Supprimer le ticket » efface la ligne et la photo.

**Phase 3 — relevé de prix simulé** (même compte, même ticket) :
- Détail → sous chaque ligne surveillée, cadre « Relevé de prix simulé » (visible seulement en simulation locale).
  Saisir `449,99` pour le téléviseur, jour `0`, « Simuler le relevé » →
  « Prix en ligne relevé : 449,99 $ le … (simulation) · Prix vu en ligne, pas en magasin. » puis l'encadré
  « Baisse possible : 50,00 $ — À confirmer en magasin avant toute demande. Ce n'est pas un remboursement. » ;
- même produit, même jour → « Déjà un relevé pour ce produit ce jour-là (un par jour) » ; changer le jour (`1`) pour rejouer ;
- prix plus haut (ex. `250` pour le casque) → « Pas de baisse repérée pour l'instant. » ;
- cloche (pastille rouge) → Notifications : « Baisse possible, à confirmer en magasin » avec le nom de la ligne et le
  montant ; un clic ouvre le ticket et marque la notification lue. En anglais (sélecteur de langue) : « Possible drop,
  to confirm in store ».
Le fournisseur simulé (`simulated_local`) n'existe que dans cette base locale (plafond fictif de 10 $, 1 ¢ par relevé,
rien n'est facturé). Le vrai fournisseur (`apify_bestbuy_ca`) reste fermé.

**Phase 4 — déclaration du client et Wallet** (après un relevé simulé à 449,99 $ sur le téléviseur) :
- « J'ai obtenu le remboursement » → montant + photo du reçu (JPEG, PNG, WebP ou PDF, n'importe quelle image fictive) ;
  `600` → refusé (« dépasse ce que vous avez payé ») ; `40,00` → « Remboursement obtenu : 40,00 $ (déclaré par vous) » ;
- Wallet → « Remboursements déclarés par vous : 40,00 $ », « Rien à retirer », la ligne du téléviseur ;
- Accueil → nombre de tickets, produits surveillés, prochaine fin de surveillance, « Reçu (déclaré par vous) » ;
- « Supprimer le ticket » efface aussi la preuve ; le Wallet revient à 0,00 $.

**Phase 4b — parcours simplifié** (base rechargée avec 0006 : `db reset` puis le script de chargement) :
- Scanner → après « Confirmer », le détail du ticket s'ouvre directement ;
- Détail : les articles d'abord, la politique ensuite, « Voir les conditions » replié ; en bas, un seul panneau
  replié « Outils de test (simulation) » (choix de l'article, prix, jour) ;
- après un relevé à 449,99 $ : « J'ai été remboursé » (bouton principal) ouvre le montant prérempli `50,00` et la
  photo ; « Le magasin a refusé » est un lien ;
- Profil → « Statut de membre du magasin » : « Non » ramène la surveillance à 30 jours, « Oui » ou « Je ne sais pas »
  à 60 jours (« Je ne sais pas » garde « à confirmer ») ;
- Wallet → un seul chiffre (« Remboursements déclarés par vous ») puis la liste par étape.

**Phase 4c — remboursement en magasin uniquement** (base rechargée avec 0007 : `db reset` puis le script ; ensuite
déconnectez-vous et reconnectez-vous) :
- Détail : « J'ai été remboursé » (bouton principal, montant prérempli) et « Le magasin a refusé » (lien), plus de
  « demande faite » ;
- rappel « Êtes-vous allé en magasin ? Avez-vous obtenu votre remboursement ? » : il apparaît 1 jour après la
  notification de baisse possible, si rien n'a été déclaré. Pour le voir tout de suite, dans Supabase Studio (SQL) :
  `UPDATE public.notifications SET created_at = now() - interval '25 hours' WHERE kind = 'opportunity';` puis
  rouvrez Notifications ;
- « Oui, remboursé » ouvre le montant prérempli ; « Le magasin a refusé » enregistre votre refus ; « Pas encore »
  donne un seul dernier rappel, 3 jours plus tard (pour le voir : `UPDATE public.notifications SET params = params ||
  jsonb_build_object('answered_at', now() - interval '73 hours') WHERE kind = 'refund_reminder';`) ;
- Wallet : deux états, « Baisse possible, à confirmer en magasin » et « Remboursement déclaré par vous ».

**Phase 4d — preuve facultative** (base rechargée avec 0008 : `db reset` puis le script ; ensuite déconnectez-vous et
reconnectez-vous) :
- « J'ai été remboursé » → montant prérempli, puis « Déclarer le remboursement » directement, sans photo ;
  `600` reste refusé (plus que le prix payé) ;
- « Ajouter une preuve (facultatif) » affiche le champ photo ; une photo ajoutée est revérifiée par le serveur ;
- « Supprimer le ticket » efface aussi les preuves éventuelles.

**Phase 5 — Politiques, gel de l'ancien moteur, consentement** (aucune nouvelle migration : pas de `db reset`
nécessaire si la base 0001 à 0008 est déjà chargée) :
- Politiques : 43 enseignes (CA V4), recherche, statut « Portée confirmée » ou « À confirmer en magasin » ; le détail
  montre délai, canaux, conditions, exclusions, comment demander, sources. Inconnu = « Inconnu ». En anglais, les
  notes restent en français (« Notes (in French) ») ;
- connexion : « Continuer avec Google » reste grisé tant que la case de confidentialité n'est pas cochée
  (NE CLIQUEZ PAS dessus en local : c'est un service externe) ;
- compte sans consentement (comme une 1re connexion Google) : seul l'écran « Votre accord avant de continuer »
  s'affiche ; « Je refuse » supprime le compte. Pour le simuler, voir les commandes de test de la phase 5 ;
- `/remboursements/…` et `/admin/couts` : « page gelée ». Liste complète : `docs/V1_LEGACY_FREEZE.md`.

**Phase 7 — Price Protect simulé** (base rechargée avec 0009 : `db reset` puis le script ; ensuite ouvrez une fenêtre
privée) :
- Détail du ticket → « Outils de test » → choisir « CASQUE SANS FIL DEMO » → « Simuler une baisse Price Protect » ;
- Notifications : « Marque Test a baissé de 10,00 $ : choisis ton avantage » → écran de choix (8 $ en carte cadeau,
  ou 10 $ sur les produits de la marque) ; « Ce choix est définitif » ;
- coupon : code-barres plein écran, fond blanc, lisible sans connexion ; carte cadeau : code texte ;
- Wallet → sections « Économies » et « Coupons » ; « Marquer comme utilisé ».
- Bannière locale (facultatif) : déposez une image dans `source\public\brands-local\` (PNG, JPG, JPEG, WEBP ou SVG) ;
  le nom du fichier devient le nom affiché de la marque. Ce dossier n'est pas versionné.
Supabase Studio (http://127.0.0.1:54323) montre `receipts`, `receipt_items`, `watches`, `audit_log`.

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

## Phase 6a — OCR prêt pour un vrai test (aucun appel réel)

Base rechargée avec 0010 (`db reset` puis le script), puis fenêtre privée.
- Scanner → après le choix du fichier, « Lecture simulée (outil de test) » : choisir une réponse OCR enregistrée
  (fichiers fictifs de `source\data\ocr-fixtures\`), par exemple « date dans le futur » ou « SKU mal lu ».
- Détail du ticket → section « À vérifier » : corriger seulement le champ signalé.
- Banc d'essai (aucun réseau) : `bun scripts/v1/ocr-bench.ts` depuis `source`.
- Garde-fous du futur test réel : `bun scripts/v1/ocr-check.ts` (n'affiche jamais la clé). La lecture réelle reste
  verrouillée dans le code (`REAL_OCR_UNLOCKED = false`).

## Phase 8 — File de correction admin

Base rechargée avec 0011 (`db reset` puis le script), puis fenêtre privée.
Le rôle admin n'est jamais donné par défaut. Pour le donner à un compte local (depuis Dealscan-v2) :

```powershell
.\source\scripts\v1\grant-admin-local.ps1 -Email demo.fr@example.test
```

Pour le retirer : ajouter `-Revoke`. Ensuite : Profil → « File À corriger (admin) ».
- Compte non admin : scanner un ticket avec une réponse douteuse (par exemple « SKU mal lu ») → seulement « Ticket reçu ».
  L'adresse `/admin/corrections` affiche « Accès réservé » (le serveur refuse, la page n'est pas seulement masquée).
- Compte admin : cloche → « Un ticket est à corriger » → photo à côté des champs lus → corriger le champ → « Valider ».
- L'utilisateur reçoit « Ticket prêt » seulement si au moins un article est surveillé.

### Phase 8 B — Aide à la photo

Scanner → choisir une image très petite ou très sombre : « Reprenez la photo » s'affiche (simple conseil, l'envoi
reste possible). Règles par enseigne : `source\data\store-rules\store-rules.json` (fichier à part, CA V4 intact).

### Phase 8 C — Tâche quotidienne simulée

Détail d'un ticket → « Outils de test (simulation) » → « Lancer la tâche maintenant » (jour décalé : 0, puis par
exemple 61 pour voir l'expiration). Relancer le même jour ne crée aucun doublon. Détails : `docs/SCHEDULER.md`.

### Phase 8 D — Finitions

- Ticket sans doute : badge vert « Lecture terminée ». Les lignes disent « Surveillé » ; la date est dans la section politique.
- Déclarer un remboursement avec une preuve : « Preuve ajoutée » sur le ticket et dans le Wallet.
- Banc d'essai : `bun scripts/v1/ocr-bench.ts` affiche aussi la part de tickets dans la file admin et de lignes surveillées.


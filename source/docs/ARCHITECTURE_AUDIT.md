# Audit d'architecture du moteur DealScan (lecture seule)

Date : 19 décembre 2026 · Branche : v2 (commit de départ `e7a7854`) · Aucun code modifié, aucun worker activé,
aucune clé, aucun appel payant.

## Comment lire ce document

Chaque constat porte une étiquette :

- **VÉRIFIÉ** : je l'ai exécuté pendant cet audit (tests, base locale, navigateur) et j'ai vu le résultat.
- **LU DANS LE CODE** : je l'ai lu dans le code ou le schéma, sans l'exécuter.
- **SUPPOSÉ** : déduction ou estimation, non vérifiée.

Ce qui a été exécuté pendant l'audit :

| Action | Résultat |
| --- | --- |
| `bunx vitest run` (suite officielle) | **VÉRIFIÉ** : 621 tests réussis, 18 ignorés (les 18 tests d'intégration demandent un laboratoire PostgreSQL séparé ; non relancés ici). |
| Anciens tests `tests/*.cjs` avec `node --test` | **VÉRIFIÉ** : 12 fichiers sur 13 échouent (module introuvable, `sharp` absent, chemin `undefined`). Ils ne font pas partie de `bun run test` : ce sont des tests orphelins. |
| Base Supabase locale (Docker) + chargement du schéma, des migrations 0000 à 0034 et des 43 politiques CA V4 | **VÉRIFIÉ** : 61 tables, 43 politiques. |
| Parcours dans l'app locale (navigateur automatisé) : inscription → envoi d'un ticket fictif → Wallet → suppression du compte | **VÉRIFIÉ** : voir maillons 1, 9 et risque n° 2. |
| Calcul d'admissibilité sur les 43 politiques avec un cas « idéal » fictif (baisse de 50 $ à 40 $, 5 jours après l'achat, quantité connue, aucun remboursement antérieur), en magasin et en ligne | **VÉRIFIÉ** : 0 cas « admissible » sur 86 (37 « à confirmer », 11 « non admissible », 38 « politique inconnue »). |
| Suppression d'un compte en base avec des données fictives (dans une transaction annulée) | **VÉRIFIÉ** : échec dès qu'une ligne de ticket a un droit d'identification (risque n° 2). |

La base locale a été arrêtée et `.env.local` supprimé après l'audit.

---

## 1. La chaîne complète, maillon par maillon

Légende des statuts : **fonctionne** (marche réellement de bout en bout) · **partiel** · **absent** · **simulé**
(seulement testé avec de fausses données).

### Maillon 1 — Envoi du ticket

- **Statut : fonctionne.**
- **Preuve : VÉRIFIÉ.** Dans l'app locale, un compte fictif envoie une image ; le ticket apparaît dans
  « Mes tickets » avec « Enseigne à identifier · En attente d'analyse ».
- **LU DANS LE CODE** (`src/lib/receipts.functions.ts`) : le serveur re-télécharge le fichier, recalcule son
  empreinte SHA-256 et refuse s'il ne correspond pas ; les doublons sont détectés ; une tâche `jobs` est créée.
- **Dépend de :** Supabase (stockage + base). Pas de service payant.

### Maillon 2 — Lecture OCR

- **Statut : partiel (jamais exécuté avec un vrai appel).**
- **Preuve :** 19 tests avec réponses simulées (**VÉRIFIÉ**, mais **simulé**). Aucun ticket n'a jamais été lu par
  le nouveau fournisseur Anthropic.
- **VÉRIFIÉ :** en local, rien ne lit le ticket. Il reste « En attente d'analyse » indéfiniment, car aucun worker
  n'est réveillé (pas de réglage `receipt_worker`, pas d'adresse de réveil).
- **LU DANS LE CODE :** la lecture ne passe que par la route `/api/public/jobs/process-receipts`, réveillée
  par un jeton de la base. Le plafond global `ocr_reservation_budget.daily_limit` vaut **NULL par défaut, ce qui veut
  dire « sans plafond »**. Il n'existe **aucun plafond par utilisateur**.
- **Dépend de :** API Anthropic (**payant**), clé non fournie.

### Maillon 3 — Identification de l'enseigne

- **Statut : partiel (fragile).**
- **Preuve : LU DANS LE CODE** (`process-receipts.ts`, l. 371-374). L'enseigne est reconnue seulement si le nom lu
  sur le ticket est **exactement égal**, en majuscules, au nom dans la table `merchants` (ex. « WALMART »). Un
  ticket où le modèle lit « Walmart Supercentre » ou « IKEA Montréal » donnera « enseigne inconnue ».
- **SUPPOSÉ :** fréquent sur de vrais tickets, à mesurer.
- **Dépend de :** la qualité de l'OCR (payant).

### Maillon 4 — Identification des produits

- **Statut : partiel.**
- **Preuve : LU DANS LE CODE + tests unitaires (simulé).**
  - Un produit n'est « confirmé » que si son code-barres est trouvé dans Open Food / Beauty / Products Facts
    (gratuit, mais surtout alimentaire et cosmétique) et corroboré par le texte du ticket.
  - Sinon, l'identification passe par des recherches payantes chez BlueCart / Scavio (Walmart.ca uniquement),
    fermées.
  - Beaucoup de tickets canadiens n'impriment pas de code-barres complet mais un numéro interne
    (UGS / SKU, numéro d'article).
- **Dépend de :** Open*Facts (gratuit, licence ODbL à respecter), BlueCart / Scavio (**payant**, fermé).

### Maillon 5 — Surveillance des prix

- **Statut : absent en pratique (code présent, fermé, une seule enseigne).**
- **Preuve : LU DANS LE CODE** (`bluecart.server.ts`, l. 26-29 et commentaire l. 33-36).
  - La seule source de prix branchée est **BlueCart pour walmart.ca**, éteinte par
    `DEALSCAN_BLUECART_COLLECTION_ENABLED`.
  - Le commentaire du code dit lui-même que le magasin demandé **n'est pas appliqué** et que le prix lu est
    **toujours le prix en ligne, jamais un prix d'étagère**.
  - La règle « surveiller seulement le magasin de l'achat » ne peut donc pas être respectée avec cette source.
  - DataForSEO existe aussi (recherche web, prix « annoncés » sans droit d'usage validé) ; il est fermé et ne
    produit jamais de preuve.
- **Dépend de :** BlueCart (**payant**). Aucune autre enseigne n'a de source de prix
  (`price_source_status: not_tested` pour les 43 politiques).

### Maillon 6 — Détection d'une baisse

- **Statut : simulé.**
- **Preuve :** tests unitaires (`refund-opportunity`, `price-database`) avec de fausses données. **LU DANS LE
  CODE :** `syncOnlineOpportunities` compare le prix payé au prix en ligne relevé et crée une « opportunité »
  et une notification dans l'app. Jamais exécuté avec un vrai prix relevé.
- **Dépend de :** maillon 5.

### Maillon 7 — Vérification de l'admissibilité (politique de l'enseigne)

- **Statut : fonctionne comme règle, mais ne peut jamais dire « admissible ».**
- **Preuve : VÉRIFIÉ.** Sur les 43 politiques CA V4, avec un cas idéal, **aucune** ne donne « admissible ». Deux
  raisons dans le code (`price-verify.ts`, l. 66-71) :
  1. toutes les politiques importées ont `automatic_eligibility_enabled: false` (règle voulue : un import n'active
     jamais l'admissibilité automatique) ;
  2. presque toutes ont des `conditions` (ex. « Reçu Walmart »), ce qui ajoute « conditions à présenter ».
- **VÉRIFIÉ pour Walmart** (la seule enseigne avec source de prix) :
  - achat en magasin → « à confirmer » (fiche `confirmed_with_review`, conditions, admissibilité automatique
    désactivée) ;
  - comparaison au prix en ligne → « non admissible » (`channel_not_covered` : la politique Walmart ne couvre que
    le magasin).
- **Dépend de :** la bibliothèque CA V4 (gratuit, maintenue à la main).
- Ce comportement prudent est **conforme à vos règles** (« dans le doute : à confirmer »). Mais il faut le savoir :
  aujourd'hui, le produit ne peut **que** dire « à confirmer en magasin ».

### Maillon 8 — Réclamation

- **Statut : absent.**
- **Preuve : LU DANS LE CODE.** `ensureClaim` crée une ligne `refund_claims` au statut « préparée ». Les fonctions
  qui la font avancer (`transitionClaim`) et qui enregistrent un versement (`recordPayment`) **ne sont appelées
  nulle part** (recherche dans tout `src/`). Aucune lettre, aucun courriel, aucun formulaire n'est envoyé à
  l'enseigne. C'est voulu (« claims are prepared, never sent ») : le client doit aller lui-même en magasin.
- **Dépend de :** rien (c'est le client qui agit).

### Maillon 9 — Remboursement

- **Statut : absent côté DealScan, déclaratif côté client.**
- **Preuve : LU DANS LE CODE.** Le seul moyen d'avoir un « reçu » est que le client déclare lui-même le montant
  obtenu (`declareRefundReceived`). Le serveur plafonne ce montant au potentiel calculé (`amount_too_high`).
  Aucune preuve (photo du reçu de remboursement) n'est demandée.
- **Dépend de :** la bonne foi du client.

### Maillon 10 — Wallet

- **Statut : fonctionne (affichage), mais n'est alimenté que par des déclarations.**
- **Preuve : VÉRIFIÉ.** Le Wallet d'un nouveau compte affiche 0,00 $ partout, « un montant potentiel n'est pas un
  remboursement reçu », retraits désactivés. **LU DANS LE CODE** (fonction SQL `pe371_wallet`) :
  « reçu » = versements confirmés + montants **déclarés** par le client ; les cases sont exclusives ; le calcul
  est fait côté serveur.
- **Dépend de :** maillons 8-9.

### Résumé de la chaîne

| # | Maillon | Statut | Preuve | Service externe |
| --- | --- | --- | --- | --- |
| 1 | Envoi du ticket | Fonctionne | Vérifié (navigateur) | Supabase |
| 2 | Lecture OCR | Partiel, jamais exécuté en vrai | Simulé | Anthropic (payant) |
| 3 | Enseigne | Partiel, fragile | Lu | — |
| 4 | Produits | Partiel | Simulé | Open*Facts (gratuit), BlueCart / Scavio (payant) |
| 5 | Surveillance des prix | Absent en pratique | Lu | BlueCart (payant), Walmart.ca seulement |
| 6 | Détection d'une baisse | Simulé | Simulé | — |
| 7 | Admissibilité | Règle OK, jamais « admissible » | Vérifié | — |
| 8 | Réclamation | Absent (voulu) | Lu | — |
| 9 | Remboursement | Déclaratif | Lu | — |
| 10 | Wallet | Affichage OK | Vérifié | — |

---

## 2. Le maillon le plus faible

**La surveillance des prix (maillon 5), et sa combinaison avec la politique de l'enseigne (maillon 7).**

Avec un vrai client aujourd'hui, la chaîne casse dès le maillon 2 : rien ne lit le ticket tant que l'OCR et le
worker ne sont pas activés. Mais c'est facile à ouvrir. Le vrai problème vient après, et il est structurel :

- il n'existe **qu'une seule source de prix** (BlueCart, walmart.ca), et elle donne un **prix en ligne** ;
- la politique Walmart CA V4 ne couvre **que le magasin**, et elle est `confirmed_with_review` ;
- donc, même si tout était activé, un client Walmart obtiendrait au mieux « à confirmer en magasin », sur la base
  d'un prix en ligne qui peut différer du prix en rayon (**VÉRIFIÉ** pour le calcul, **SUPPOSÉ** pour l'écart de
  prix réel) ;
- les 13 enseignes `confirmed_scope` (IKEA, Best Buy, Home Depot, Decathlon…) n'ont **aucune** source de prix.

En clair : la promesse « on surveille le prix et on vous dit quand réclamer » n'est tenue pour **aucune** enseigne
aujourd'hui.

---

## 3. Les 10 principaux risques et bugs (par gravité pour un lancement commercial)

1. **Promesse non tenue : aucune enseigne ne peut aboutir de A à Z.**
   - **VÉRIFIÉ :** 0 « admissible » ; une seule source de prix, en ligne, pour une enseigne dont la politique est
     en magasin.
   - Annoncer « nous récupérons votre argent » serait trompeur (risque Loi sur la protection du consommateur,
     **SUPPOSÉ** sans avis juridique).
2. **Suppression de compte qui échoue et efface quand même les photos (Loi 25, droit à l'effacement).**
   - **VÉRIFIÉ :** la suppression en base échoue si une ligne de ticket a un droit d'identification
     (`ds_ident_grant` → `receipt_items` sans suppression en cascade).
   - **LU DANS LE CODE :** `deleteMyAccount` supprime les photos **avant** le compte. En cas d'échec, les photos
     sont perdues mais le compte, les tickets lus et les lignes restent. Même ordre dans `deleteOwnedReceipt`.
   - Le message « toutes vos données seront effacées » est alors faux.
3. **Données personnelles qui survivent à la suppression.**
   - **LU DANS LE CODE / catalogue :** `audit_log`, `monitoring_quota_periods`, `monitoring_quota_reservations`,
     `pe22_task_watch_bindings` et `launch_user_display_rights` gardent l'identifiant de l'utilisateur sans lien de
     suppression.
   - **VÉRIFIÉ :** après une suppression réussie, `audit_log` garde l'identifiant du compte supprimé.
4. **Loi 25 : pas de politique de confidentialité, pas de consentement, transfert hors Québec non annoncé.**
   - **LU DANS LE CODE :** aucune page de confidentialité ni case de consentement ; le profil dit seulement
     « vos tickets sont stockés de façon privée ».
   - Avec l'OCR activé, la photo du ticket (qui peut contenir nom, 4 derniers chiffres de carte, adresse du
     magasin) part chez Anthropic (États-Unis).
   - La Loi 25 demande d'informer la personne et de faire une évaluation des facteurs relatifs à la vie privée
     avant un transfert hors Québec (**SUPPOSÉ** : à confirmer avec un juriste).
   - Pas de responsable de la protection des renseignements nommé dans l'app.
5. **Dépense OCR sans plafond par défaut.**
   - **LU DANS LE CODE :** `daily_limit = NULL`, ce qui veut dire illimité ; aucun plafond par utilisateur ;
     l'envoi de tickets n'a pas de limite de fréquence.
   - Un compte peut envoyer des centaines d'images différentes et déclencher autant de lectures payantes si le
     worker est actif.
6. **Exportation des données incomplète (Loi 25, droit d'accès et de portabilité).**
   - **LU DANS LE CODE :** `exportMyData` exporte profil, tickets, analyses et lignes, mais pas les surveillances,
     opportunités, notifications, réclamations ni remboursements déclarés.
7. **« Reçu » au Wallet sur simple déclaration.**
   - **LU DANS LE CODE :** le client tape un montant (plafonné) et il compte comme « reçu », sans preuve.
   - Acceptable si l'écran dit clairement « déclaré par vous ». À vérifier dans l'interface (**non vérifié**).
   - Dangereux si un jour ces montants servent à facturer une commission.
8. **Notification qui sonne comme une promesse, et texte non traduit.**
   - **LU DANS LE CODE :** le corps de la notification dit « Jusqu'à X $ à réclamer » même quand le statut est
     « à confirmer ». Le titre dit bien « Remboursement potentiel — À confirmer en magasin ».
   - Le corps est écrit en dur en français côté serveur (`refund-opportunity.server.ts`, l. 138), ce qui contredit
     la règle bilingue ; un client anglophone le reçoit en français.
9. **Enseigne reconnue seulement par égalité exacte du nom.**
   - **LU DANS LE CODE :** voir maillon 3. Résultat probable : beaucoup de tickets « enseigne à identifier »
     (**SUPPOSÉ**), donc aucune politique appliquée.
10. **Tests qui donnent une fausse impression de couverture.**
    - **VÉRIFIÉ :** 12 anciens fichiers de tests sur 13 ne tournent pas ; les 18 tests d'intégration sont ignorés
      par défaut ; la migration 0024 manque à l'archive pour `ocr-reservation`.
    - **LU DANS LE CODE :** la migration 0005, déjà dans le journal, contient des blocs marqués
      « LOCAL CANDIDATE ONLY. Do not deploy… ».
    - La partie qui coûte de l'argent (collecte, réservations, envelopes) n'a jamais tourné en vrai.

Non vérifié et à garder en tête :

- l'état de la base de production (Lovable Cloud) ;
- les règles de sécurité d'accès aux lignes (RLS) en conditions réelles ;
- le comportement réel d'Anthropic sur de vrais tickets ;
- la légalité de la collecte de prix chez chaque enseigne (conditions d'utilisation).

---

## 4. Ce qui est sur-construit

Mesures (**VÉRIFIÉ**) :

- **61 tables** (schémas `public` et `dealscan_pe_shadow`), **143 fonctions SQL**, **19 déclencheurs** ;
- 30 migrations, dont 9 manuelles hors journal Drizzle (0021 à 0034) ;
- environ 7 900 lignes dans `src/lib`, 8 500 dans `scripts/` (laboratoires), 3 000 de migrations ;
- 3 routes worker et 16 interrupteurs `DEALSCAN_*`.

Pour une V1 avec **une** enseigne, une grande partie sert à optimiser des coûts d'une collecte qui n'existe pas
encore.

| Partie | Ce que c'est | Recommandation |
| --- | --- | --- |
| `pe22_*`, `pe33_*`, `pe36_*`, `pe364_dirty`, `launch_*` (journal de publication, contrôle pilote, droits d'affichage), schéma `dealscan_pe_shadow` | Comptabilité de crédits fournisseur, rapprochements, mode « ombre », pilote de lancement | **Geler puis supprimer** de la V1 |
| `ds_ident_*` (droits, tentatives, quotas, rapprochement), `ds_identity_jobs/wakeups`, `merchant_match_requalifications`, « enveloppe dynamique » (0020) | Achat contrôlé de recherches d'identification et requalification automatique | **Geler** ; remplacer par une identification simple (code imprimé + correction par le client) |
| `monitoring_quota_*`, `monitoring_authorizations`, `monitoring_revocation_audit`, `ocr_expense_ledger`, `ocr_reservation_daily_count` | Quotas et registres de dépenses multiples | Garder **un seul** plafond simple (par jour et par utilisateur) |
| Mutualisation des prix entre utilisateurs (`price_contexts` complexes, `watch_observation_links`, garde 0027) | Un relevé sert à plusieurs acheteurs | **Reporter** : inutile tant qu'il y a peu de clients |
| Learning / Knowledge Engine (`receipt_knowledge`, `product_aliases` apprentissage) | Apprentissage par enseigne | **Geler** |
| DataForSEO, Scavio, UPCitemdb, BlueCart pilotes | Quatre fournisseurs pour une enseigne | **Garder au plus un** fournisseur de prix |
| `scripts/` (x1-*, pe09, re14, walmart-pilot…) et `X1_RELEASE_*.md` | Laboratoires et notes de livraison | **Archiver** hors du dépôt de l'app |
| `tests/*.cjs` orphelins | Ne tournent pas | Réparer les utiles ou supprimer |
| Doublon `refund_claims` / `refund_payments` **et** `refund_opportunities` + déclaration | Deux circuits de remboursement | **Garder un seul circuit** (opportunité → déclaration avec preuve) |

**À garder (bonne qualité, VÉRIFIÉ par les tests unitaires) :**

- envoi sécurisé des tickets ;
- normalisation et rapprochement du total (`receipt-engine.ts`) ;
- adaptateur OCR remplaçable ;
- bibliothèque CA V4 et règles pures (`price-verify.ts`, `special-rules.ts`) ;
- calcul du Wallet ;
- bilinguisme et ses tests ;
- garde de verrouillage des dépendances.

---

## 5. Recommandation honnête

**Simplifier fortement**, sans tout reconstruire.

- Les briques de base (envoi, lecture, règles de politique, Wallet) sont saines et bien testées : les jeter
  ferait perdre du temps.
- Le cœur « collecte / quotas / mutualisation / identification payante » est démesuré, jamais exécuté en vrai, et
  il complique chaque correction (61 tables, contraintes croisées : c'est l'une d'elles qui bloque la suppression
  de compte).
- Comme il n'y a **aucune donnée réelle d'utilisateur**, la voie la plus sûre est un **nouveau schéma V1 compact**
  (environ 12-15 tables) sur une base neuve, en y portant les modules purs existants. Pas de « nettoyage » des
  61 tables en place.

**Ordre de travail proposé et effort (SUPPOSÉ, pour une personne aidée de Claude, en semaines de travail) :**

1. **Décisions** (section 6) : enseigne de départ, source de prix, OCR. Quelques jours.
2. **Schéma V1 compact** :
   - tables : profils, tickets, lignes, enseignes, politiques, surveillances, relevés de prix, opportunités,
     remboursements déclarés, notifications, journal ;
   - suppression en cascade partout ;
   - un plafond OCR par utilisateur et par jour.
   - 1 semaine.
3. **Loi 25 minimum** :
   - page de confidentialité ;
   - consentement à l'inscription (avec mention du transfert à Anthropic) ;
   - suppression ordonnée (base d'abord, fichiers ensuite) ;
   - export complet ;
   - responsable nommé.
   - 3-5 jours (+ avis juridique externe).
4. **OCR réel sur 20-30 tickets fictifs ou de test de l'enseigne choisie** (avec votre accord écrit), puis
   reconnaissance d'enseigne tolérante (alias). 1 semaine.
5. **Source de prix pour l'enseigne choisie**, sur le **même canal** que sa politique. Un relevé par jour.
   1-2 semaines selon la source.
6. **Opportunité → texte clair → déclaration du remboursement avec photo du reçu**, notifications traduites.
   1 semaine.
7. **Test de bout en bout** avec 3-5 testeurs volontaires, sur données de test. 1 semaine.

**Total estimé : 5 à 8 semaines** pour une V1 qui fonctionne vraiment de A à Z avec une enseigne (**SUPPOSÉ**).
Le point le plus incertain est l'étape 5 : la source de prix.

---

## 6. Les décisions qui vous appartiennent

Les prix et coûts ci-dessous sont des estimations, à confirmer chez chaque fournisseur.

### Décision A — Enseigne de départ

Critères :

1. politique `confirmed_scope` dans CA V4 ;
2. politique couvrant le canal où l'on peut lire le prix ;
3. tickets avec un numéro d'article exploitable.

| Option | Pour | Contre / risque |
| --- | --- | --- |
| **Walmart** (déjà câblé) | Source BlueCart existante, nombreux tickets | Politique `confirmed_with_review` et **magasin seulement** ; prix lu = en ligne ⇒ jamais mieux que « à confirmer » (**VÉRIFIÉ**) |
| **IKEA** (`confirmed_scope`, magasin + en ligne, 30 jours) | Politique claire dans CA V4 ; numéros d'article imprimés sur le ticket (**SUPPOSÉ**) | Aucune source de prix aujourd'hui ; lecture du site soumise à ses conditions d'utilisation |
| **Best Buy** (`confirmed_scope`, magasin + en ligne, 30 jours) | Produits chers ⇒ baisses intéressantes ; SKU sur le ticket (**SUPPOSÉ**) | Aucune source de prix ; règles électronique / membres à confirmer |
| **Home Depot** (`confirmed_scope`, magasin + en ligne, 30 jours) | Politique claire | Aucune source ; prix variables par magasin (**SUPPOSÉ**) |

### Décision B — Source de prix

| Option | Coût | Risque |
| --- | --- | --- |
| Fournisseur payant (BlueCart / Scavio) | Au crédit par requête (tarif à vérifier sur votre contrat) | Walmart.ca seulement ; prix en ligne, pas de magasin |
| Lecture directe du site de l'enseigne | Faible (serveur) | Conditions d'utilisation, blocages, maintenance ; à faire valider juridiquement |
| Le client vérifie lui-même : DealScan rappelle « vérifiez le prix de X avant le JJ/MM » et le client saisit le prix vu | Gratuit | Moins « magique », mais honnête et légal ; aucune promesse de prix |
| Partenariat / flux officiel de l'enseigne | Négociation | Long à obtenir |

### Décision C — OCR

| Option | Coût estimé par ticket (**SUPPOSÉ**, ~3 000 jetons en entrée et ~3 000 en sortie) | Risque |
| --- | --- | --- |
| Claude Haiku 5.5 | ≈ 0,002 $ US | Qualité à mesurer sur vrais tickets |
| Claude Sonnet 5.5 | ≈ 0,04 $ US | Bon compromis probable |
| Claude Opus 5.5 (défaut actuel) | ≈ 0,07 $ US | Le plus cher |
| Tesseract (gratuit, local) | 0 $ | Pas branché ; qualité faible sur tickets froissés ; beaucoup de code de nettoyage |

Avec tout OCR externe : transfert de données hors Québec à déclarer (Loi 25).

### Décision D — Ce que DealScan promet

Le texte commercial doit suivre ce que le moteur sait faire :

- **aujourd'hui** : « on repère une baisse possible, vous confirmez en magasin » ;
- **pas** « on récupère votre argent ».

C'est une décision commerciale et juridique, pas technique.

### Décision E — Garder, geler ou supprimer

Valider la liste de la section 4 avant toute suppression. Rien n'a été supprimé.

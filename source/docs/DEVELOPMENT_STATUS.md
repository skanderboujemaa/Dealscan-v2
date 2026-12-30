# Statut de développement

## Phase 0 — Architecture : livrée
Schéma (profiles, user_roles, merchants, policies, policy_imports, receipts, jobs, audit_log), RLS, bucket privé `receipts`, contrats dans AGENTS.md.

## Phase 1 — Fondations : livrée
Auth email + Google, profil/paramètres, 5 onglets, ouverture sur Scanner, design system violet clair/sombre, dépôt de tickets (photo/fichier) avec anti-doublon, export et suppression du compte.

## Phase 2 (Receipt Engine) — livrée
OCR réel via fournisseur remplaçable, JSON strict, normalisation, rapprochement du total, produits pesés, 70 lignes du ticket Walmart comptabilisées, doublons SHA-256 et métier, pipeline durable avec checkpoints, verrous, reprise et métriques. Learning Engine initial : connaissances de mise en page validées et mutualisables sans données personnelles. Worker HTTP et planification configurés ; déclenchement automatique à valider après publication (prévisualisation externe HTTP 401). Architecture complète : docs/INTELLIGENCE_ENGINE.md.

## Phase 6 (partielle) — Bibliothèque CA V4 importée : 43 politiques, éligibilité auto désactivée.

## Restant / prochaine phase (3)
Product Identification Engine et bibliothèque produits, puis Price Discovery/Monitoring. Plus tard : détection de contours caméra, import email (OAuth), Apple Sign-In.

## Phase 3 — Détail interactif des tickets (2026-12-11)
- Page `/tickets/$receiptId` : date d'achat vs date d'importation, document original (lien signé 5 min), étapes réelles du Receipt Engine (job_events), moteurs suivants affichés « Non développé ».
- Lignes réparties Produits / Comptables / Autres ; produits pesés fusionnés avec leur ligne de poids (Walmart : 29 produits, 6 comptables, 32 autres = 70 lignes).
- Champs des moteurs non développés affichés « Non disponible », jamais simulés.
- Corrections utilisateur via server functions (`correctReceiptItem`, `correctReceiptPurchaseDate`) : valeurs d'origine conservées (`original_values`, `original_purchase_date`) + audit_log.
- Aucun nouvel OCR : ticket Walmart existant réutilisé.

## Phase A — Product Identity Engine (2026-12-11)
- Tables products, product_aliases, price_contexts, product_source_lookups; receipt_items reliés au produit et au contexte; 37 enseignes de lancement marquées (17 ajoutées sans politique).
- Sources : Open Food Facts, Open Beauty Facts, Open Products Facts (ODbL), sans IA. Déclenché à la fin du Receipt Engine.
- Walmart 213,61 $ (règle stricte) : 7 confirmées, 15 candidates, 7 non identifiées; recherches négatives valables 30 jours; poids variables regroupés par clé VW:2xxxxx; origine/licence ODbL séparée des correspondances propriétaires. Test 2 comptes : 19 correspondances réutilisées, 0 recherche, 0 IA d identification, aucune donnée du 1er compte visible.

## Knowledge & Price Database (B+C réduit)
Observations anonymes, index inversé des achats surveillés (30 j), signaux de baisse historiques; Radar/Watch/Verify non branchés; aucune source annoncée/vérifiée encore.

## Phase D (démonstration)
Source testée : Open Prices (ODbL, gratuite). Aucun prix CAD pour les 6 produits confirmés; résultats négatifs mémorisés (product_source_lookups, source open_prices). Contextes complétés avec le magasin 03007 du ticket. Durée de surveillance 30 j provisoire, à dériver des politiques.

## Price Radar + Price Watch (2026-12-12)
- Radar automatique après observation autorisée; signaux individuels idempotents, indicatifs et hors Wallet.
- Watch : planificateur SQL quotidien à 05:15 UTC; une tâche `price_collect` par contexte et cycle dans jobs, bloquée sans droits externes validés. Observations du jour réutilisées, aucune collecte externe/IA.
- Délais calculés depuis la dernière politique active, début explicite purchase et canal compatible; sinon policy_unknown, jamais 30 jours par défaut. Délais réévalués quotidiennement; achats expirés exclus.
- Connaissances de sources et métriques locales conservées dans receipt_knowledge; coûts et latences externes inconnus restent null. Aucun classement externe prétendu validé.
- Tests : 18 tests Vitest réussis et scénario SQL isolé avec 1 000 achats, deux contextes, relances, droits, expiration, cache; fixtures intégralement annulées.
- Price Verify, Eligibility, activation DataForSEO et interface restent hors périmètre.
- Price Verify + Eligibility Engine : règles et stockage livrés, testés ; aucune source autorisée ne produit encore de prix vérifié.
- Refund Engine + rapprochement Wallet : demandes, versements confirmés, chaîne Verify→Eligibility→Refund→Wallet branchée ; aucune source de prix vérifié active.

## Validation intégrée locale (2026-12-12)
- 50 tests réussis, dont 6 scénarios utilisant les fonctions serveur et PostgreSQL/PostgREST isolés; détail dans docs/ENGINE_INTEGRATION_VALIDATION.md.
- Ticket réel: normalisation 70 lignes / 213,61 CAD, 19 alias réutilisés, 26 observations sans doublon; aucun OCR ni appel externe.
- Trois achats et prix synthétiques: 1 vérification, 3 décisions/demandes, 6 versements, économies 4 / 1 / 7,50 CAD; accès RLS par trois sujets JWT locaux.
- Correction: preuve identique encore valide réutilisée sans réécriture de son horodatage.
- Non validés: comptes/login réels, worker HTTP complet, exécution quotidienne effective, prix marchand réel. Variante et quantités réelles restent incomplètes.

## Automatisation des modules existants (2026-12-12)
- Le worker planifié existant consomme aussi les tâches `price_collect` avec bail, tentatives et clôture; aucun appel si le fournisseur ou ses identifiants sont absents.
- Le planificateur quotidien transmet le domaine officiel configuré; les tâches existantes ont été préparées sans les exécuter.
- Les observations confirmées avec droits de mutualisation et sans vérification sont transmises automatiquement à Price Verify, puis Eligibility et Refund. Les demandes sont seulement préparées.
- Les prix de ticket, indicatifs non autorisés et preuves incomplètes ou incohérentes ne deviennent pas des prix vérifiés. Wallet inchangé: versements confirmés uniquement.
- Tests unitaires isolés et scénario PostgreSQL d'intégration mis à jour; aucun appel externe payant ni activation DataForSEO.

## V2 Phase 1a — Bilinguisme FR/EN (2026-12-19)
Livré : src/lib/i18n.ts (dictionnaire typé FR/EN, pluriels, CAD fr-CA/en-CA), langue résolue côté serveur (cookie `dealscan_locale`, puis Accept-Language, puis français), sélecteur dans Profil et sur la page de connexion. Écrans traduits : navigation, Scanner et import, Accueil, Connexion, Wallet (retraits affichés à 0), Profil, pages 404/erreur. Contrôles de fichier : codes stables traduits côté client.
Restant (phase 1b) : Mes tickets et détail, Politiques, Notifications, fiche de remboursement, réinitialisation du mot de passe, libellés de statut des modules lib.

## V2 Phase 1b — Bilinguisme FR/EN terminé (2026-12-19)
Écrans traduits : Mes tickets et détail du ticket, Politiques (liste et fiche), Notifications, fiche de remboursement, réinitialisation du mot de passe, visualiseur de document, suppression de ticket. Les codes serveur (statuts, raisons, étapes, types de ligne, éligibilité, historique, pilote) sont traduits côté client par `translateCode` ; un code inconnu s'affiche tel quel. Une valeur nulle de politique s'affiche « Inconnu / Unknown ».
Limites : le contenu des politiques (conditions, exclusions, notes) et les textes de notifications enregistrés restent dans leur langue d'origine (avis affiché en anglais). Écrans admin (coûts) et module pilote non utilisé laissés en français.

## V2 — Import CA V4
- Bibliothèque CA V4 versionnée dans `data/policies/`, validée (43/43, id uniques, pays CA) et importée dans la base jetable uniquement.
- Import hors ligne : `src/lib/policy-import.ts` et `scripts/policies/import-library.ts`. Idempotent, atomique, éligibilité automatique toujours coupée.
- Schéma : champs V4 supplémentaires. Détail politique : points de départ traduits, départ manquant affiché « inconnu », règles particulières, garantie concurrentielle distincte, canaux Application/Téléphone.
- Tests : `src/test/policy-import.test.tsx` (11). Le moteur n'applique pas encore les règles concurrentielles séparées.

## V2 Phase 2.1 — Traduction FR/EN complète
- Textes dans `src/locales/fr.ts` (langue par défaut) et `src/locales/en.ts` ; `src/lib/i18n.ts` garde la résolution (cookie, puis langue du navigateur, puis fr) et le formatage.
- Derniers écrans traduits : administration des coûts, centre de contrôle des coûts, sélection de surveillance (pilote), bouton de fermeture des fenêtres. Le serveur envoie des codes (`unattributed`, coûts non récupérables).
- Profil : le sélecteur de langue reste disponible même si le profil ne charge pas.
- Tests : parité des clés dans les deux sens (`i18n-parity`), aucun texte en dur dans routes, composants et hooks (`i18n-hardcoded`), rendu EN des composants traduits.

## V2 Phase 2.2 — Fréquence de surveillance
- Règle pure `src/lib/monitoring-frequency.ts` : 1 relevé/jour par défaut ; 3/jour si l'échéance est à 3 jours ou moins, 6/jour le dernier jour ; 2/jour si 5 acheteurs ou plus sur le même contexte ; 3/jour si au moins 3 changements de prix sur 7 jours. Fait inconnu = pas de hausse. Plafond 6/jour, abaissable seulement.
- Grille fixe de 6 créneaux de 4 h à partir de 06:00 (Montréal) ; aucun relevé à l'échéance ou après ; enseigne et magasin d'achat seulement ; un relevé par contexte partagé.
- Réglages : `engine_controls.monitoring_frequency` (migration manuelle 0034, contrainte CHECK, rollback `scripts/monitoring-frequency/rollback.sql`), testés sur la base jetable seulement.
- Le moteur shadow PE-363 (`nextDue`) suit la même règle (avant : jusqu'à 24 relevés/jour).
- Non branché : la file SQL (`pe23_plan`, cycle = date) reste à 1 relevé/jour ; workers en pause, aucun appel fournisseur.

## V2 Phase 2.3 — Accueil avec données réelles
- `getMyHome` (serveur, session requise) lit les tickets, le Wallet et les surveillances de l'utilisateur ; règle pure `src/lib/home.ts` (`buildHome`).
- Trois sections : tickets (total, en traitement, action requise, 3 derniers), potentiel (à confirmer, admissible, réclamation en cours, reçu séparé), surveillance (produits surveillés, baisses, identification, suspendus, relevés à vérifier, prochaine vérification).
- Une section illisible s'affiche « indisponible », jamais 0 $. États vides soignés avec lien vers le scanner. Anciens textes fixes (actualités, partenaires) retirés.
- Tests : `src/test/home.test.tsx` (7). Vérifié dans le navigateur en FR/EN sur la base jetable (utilisateurs synthétiques).

## V2 Phase 2.4 — Règles spéciales CA V4 dans le moteur
- Règle pure `src/lib/special-rules.ts`, appelée par `assessEligibility` : nombre d'ajustements (propre prix), délai membres, délai électronique, délai achat soldé, régions exclues, garantie concurrentielle séparée (son propre délai, jamais `days`).
- Fait inconnu, champ de politique inconnu, fenêtre concurrentielle inconnue ou délais en conflit ⇒ « à confirmer ». Seule une fiche `confirmed_scope` peut être « admissible » (et l'import garde l'admissibilité automatique désactivée). Le bonus concurrentiel n'est jamais ajouté au montant.
- Nouveaux motifs traduits FR/EN. Les faits (membre, région, ajustements…) ne sont pas encore fournis par le serveur : ils restent inconnus, donc « à confirmer ».
- Tests : `src/test/special-rules.test.ts` (50), sur les fiches réelles CA V4 (Decathlon, Best Buy, Staples, Due West, Lee, Linen Chest) et des politiques synthétiques.

## OCR Anthropic (v2)

- `@lovable.dev/ai-gateway` remplacé dans `receipt-ocr.server.ts` par l'API Anthropic (HTTP direct, sans SDK, lock inchangé).
- `ANTHROPIC_API_KEY` vide par défaut ; modèle via `DEALSCAN_RECEIPT_OCR_MODEL` (opus-5-5 par défaut, sonnet-5-5, haiku-5-5).
- Garde-fous conservés : `ocr_reservation_budget.daily_limit`, mode OCR seul, workers en pause, fournisseurs fermés.
- Tests avec réponses simulées (`src/test/receipt-ocr-anthropic.test.ts`) ; aucun appel réel effectué.
- Variables `LOVABLE_*` non renommées (plan séparé à valider).

## Décision V1 : enseigne de départ = Best Buy (19 déc. 2026)

- Choix du propriétaire, à la suite de `docs/ARCHITECTURE_AUDIT.md`.
- CA V4 `DPL-CA-BESTBUY` :
  - statut `confirmed_scope`, canaux magasin et en ligne, 30 jours (60 jours pour les membres) ;
  - prix propre et prix concurrent couverts ;
  - 5 conditions et 7 exclusions (Marketplace, boîte ouverte, reconditionné…) ;
  - `price_source_status: not_tested`.
- Code existant, jamais exécuté : `src/lib/dealscan-pe/providers.ts` décrit des requêtes Scrappa (`bestbuy-ca`) et
  Scavio (`bestbuy`) par SKU à 8 chiffres, avec `dispatch_allowed: false`.
- Prochaine décision : la source de prix Best Buy.

## Décision V1 : source de prix = le client vérifie lui-même (19 déc. 2026) — REMPLACÉE par la décision B

- Aucun fournisseur de prix et aucune lecture de bestbuy.ca. DealScan rappelle au client de vérifier le prix
  avant la fin du délai, et le client saisit le prix vu.
- Un prix saisi par le client est une valeur du navigateur : il n'est jamais « vérifié ». Le résultat reste
  « à confirmer » et le montant est présenté comme « selon le prix que vous avez indiqué ».
- Aucun lien produit fabriqué : le client cherche le SKU lui-même.

## V1 — Phase 1 : schéma compact (fait)

- `db/v1` : 14 tables, migration + rollback, garde « base neuve ». Voir `docs/V1_SCHEMA.md`.
- Tests :
  - statiques : `src/test/v1-schema.test.ts` (9) ;
  - intégration sur Supabase local : `src/test/v1-schema.integration.test.ts` (7, sur demande ; passé 2 fois de
    suite) : RLS, plafonds OCR, Wallet, cascade de suppression.
- L'app n'utilise pas encore ce schéma.
- Plafond confirmé par le propriétaire (19 déc. 2026) : 3 lectures OCR par utilisateur et par jour.

## V1 — Phase 2 : Loi 25 minimum (fait)

- **Décisions du propriétaire (19 déc. 2026) :**
  - responsable de la protection des renseignements via `DEALSCAN_PRIVACY_OFFICER_NAME` et `_EMAIL` ;
  - conservation jusqu'au délai d'ajustement de l'enseigne, tout effacé à ce délai ;
  - 30 jours après l'envoi si le délai est inconnu.
- **Base :** `db/v1` 0002 (file d'effacement, conservation, purge, consentements, export) ; serveur dans
  `src/lib/v1/privacy*.ts`.
- **Interface :**
  - page publique `/confidentialite` (FR/EN, version provisoire à faire valider par un juriste) ;
  - cases de consentement à l'inscription (confidentialité obligatoire, transfert OCR facultatif) ;
  - Google masqué à l'inscription, car le consentement ne passe pas par ce mode ;
  - liens depuis la connexion et le profil.
- **Limites connues :**
  - Google en mode « connexion » peut encore créer un compte sans consentement (garde à prévoir quand l'app lira
    la V1) ;
  - la suppression de l'ancien moteur, gelé, n'est pas modifiée ;
  - la purge n'est pas planifiée.


## Décisions de l'audit du 19 déc. 2026 (D, A, B, C, E)

- **D** : « on repère une baisse possible, vous confirmez en magasin ». Aucun texte ne promet de récupérer de l'argent.
  Textes encore contraires (non corrigés) : `app.tagline`, `scanner.headlineAccent`, `scanner.*` « récupérer la
  différence », `home.potentialTotal`, `wallet.potentialLeft`, connexion.
- **A** : Best Buy Canada.
- **B** : source de prix automatique (remplace « le client vérifie lui-même »). Voir `docs/PRICE_PROVIDER.md`.
- **C** : OCR Sonnet par défaut, Haiku possible, Opus refusé ; 3 lectures par utilisateur et par jour.
- **E** : gel de la section 4 de l'audit (pe22/33/36, launch_*, ds_ident_*, quotas multiples, mutualisation,
  Learning Engine, fournisseurs DataForSEO/Scavio/UPCitemdb/BlueCart, laboratoires `scripts/`, double circuit de
  remboursement). **Rien n'est supprimé** sans accord écrit.

## V1 — Fournisseur de prix Apify / Best Buy (construit, fermé)

- Interface `PriceProvider` + adaptateur Apify, migration 0003 (budget 10 $, 20 produits, 1 relevé par jour).
- Tests : `src/test/v1-price-provider.test.ts` (22, réponses simulées, tout appel réseau réel fait échouer le test),
  statiques 0003, intégration locale 0003 + bout en bout PostgREST (18, passé 2 fois).
- **Rien d'activé, aucun appel réel.** Risque juridique : les conditions de Best Buy Canada interdisent le scraping.

## V1 — Branchement de l'app, phase 1 : socle local (fait)

- `scripts/v1/load-v1-local.ps1` (et `.sh`) : 0001 à 0003 + Best Buy, politique CA V4 `DPL-CA-BESTBUY`
  (admissibilité automatique forcée à faux), deux comptes fictifs `@example.test`. Refuse une base non vide ou
  avec un compte réel.
- `src/lib/v1/local-mode.ts` : les modes simulés exigent `DEALSCAN_V1_SIMULATION=true`, une base locale et hors
  production.
- Vérifié sur Supabase local : connexion réelle du compte fictif, profil et consentement créés, RLS (le compte voit
  son seul profil, pas le budget du fournisseur), second chargement refusé.
- Slogan : en attente du choix du propriétaire (1, 2 ou 3).

## Slogan retenu (19 déc. 2026)

- « Un ticket scanné, des dollars à la clé ! » / "Scan a receipt, get money back!", exception explicite au test de la
  décision D, toujours suivi de « baisse possible, à confirmer en magasin » (connexion, scanner, page de
  présentation). Inscrit dans la liste à faire relire par un juriste.

## V1 — Branchement de l'app, phase 2 : tickets (fait)

- `DEALSCAN_DATA_MODEL=v1` : Scanner, Mes tickets et Détail passent sur la V1 ; sinon l'ancien moteur (gelé, intact).
- Lecture **simulée** seulement (ticket Best Buy fictif, SKU 9900xxxx), base locale + `DEALSCAN_V1_SIMULATION=true`.
  Aucune lecture réelle, aucun appel externe.
- Migration 0004 (+ rollback) ; enseigne par alias exact ; SKU obligatoire pour surveiller ; délai CA V4.
- Vérifié dans un vrai navigateur sur Supabase local : envoi, lecture, doublon refusé, détail FR/EN, suppression
  (ligne, fichier et journal). Accueil/Wallet/Notifications/Politiques : « Données indisponibles » jusqu'aux phases 3 à 5.

## V1 — Branchement de l'app, phase 3 : relevé de prix simulé, opportunité, notifications (fait)

- Fournisseur `simulated_local` (aucun réseau) : même chemin que le vrai relevé (réservation, un relevé par produit
  et par jour, plafond, évaluation CA V4). Sa ligne de budget est créée par les données de départ LOCALES seulement ;
  `apify_bestbuy_ca` reste fermé. Aucune nouvelle migration.
- Serveur : `simulatePriceReadingV1` refusé hors base locale / sans `DEALSCAN_V1_SIMULATION=true` / en production ;
  ligne du client uniquement. Opportunité toujours `to_confirm` (« à confirmer en magasin »), jamais `eligible`.
- Détail du ticket : prix en ligne relevé (« pas en magasin »), baisse possible et points à vérifier (codes traduits).
- Notifications V1 (page + cloche) : codes et paramètres traduits FR/EN, lien vers le ticket, lecture marquée par le
  serveur. Wallet et Accueil V1 : phase 4.
- Vérifié : tests unitaires, intégration sur base jetable (23/23, deux fois), vrai navigateur FR et EN.

## V1 — Branchement de l'app, phase 4 : déclaration du client, Wallet, Accueil (fait)

- Migration 0005 (+ rollback) : `v1_declare_refund`, serveur uniquement, propriétaire uniquement, tout ou rien.
- Détail du ticket : « J'ai fait la demande en magasin », « Le magasin a refusé », « J'ai obtenu le remboursement »
  (montant + photo du reçu, obligatoire ; plafond = prix payé pour la ligne ; correction possible, la dernière fait foi).
- Preuve : déposée par le navigateur dans son dossier (sans écrasement), revérifiée par le serveur (taille, empreinte),
  effacée avec le ticket.
- Wallet V1 et Accueil V1 : montants calculés par le serveur ; « reçu » = déclaré par vous ; rien à retirer.
- Vérifié : tests unitaires, intégration sur base jetable (24/24, deux fois), vrai navigateur FR et EN.

## V1 — Phase 4b : parcours simplifié (fait)

- Détail : articles et opportunité d'abord ; conditions et exclusions repliées (« Voir les conditions »), traduites
  en anglais dans la couche d'affichage (`src/lib/v1/policy-text.ts`, CA V4 inchangé ; « Best Buy Affaires » reste en
  français, pas d'équivalent anglais confirmé) ; un seul panneau « Outils de test (simulation) » en bas.
- Déclaration : un bouton principal « J'ai été remboursé » (montant prérempli, modifiable, photo obligatoire) ;
  demande et refus en liens. Règles serveur inchangées.
- Migration 0006 (+ rollback) : rappel « Avez-vous obtenu votre remboursement ? » créé par le serveur à l'ouverture
  de l'app, 1 jour après la demande ; « Oui » ouvre le montant prérempli.
- Profil : statut de membre (oui / non / inconnu), demandé une fois ; délais des surveillances actives recalculés.
- Wallet : un seul chiffre principal, liste par étape. Scanner : le détail s'ouvre après l'envoi.
- Vérifié : tests unitaires (760), intégration sur base jetable (25/25, deux fois), vrai navigateur FR et EN.

## V1 — Phase 4c : remboursement en magasin uniquement (fait)

- Plus de « J'ai fait la demande en magasin » ni de statut « Demande faite » à l'écran (détail, Wallet, Accueil,
  FR/EN). Le serveur refuse une nouvelle demande faite.
- Anciennes données `claim_in_progress` : ni converties ni effacées ; affichées comme une baisse possible, à confirmer
  en magasin, avec les mêmes actions.
- Migration 0007 (+ rollback) : rappel 1 jour après la notification de baisse possible, sans déclaration ; trois
  réponses (Oui, remboursé / Le magasin a refusé / Pas encore) ; au plus deux rappels.
- Wallet : deux états. Vérifié : tests unitaires, intégration (25/25, deux fois), vrai navigateur FR et EN.

## V1 — Phase 4d : preuve facultative (fait)

- Déclaration « J'ai été remboursé » : montant prérempli, modifiable, plafonné au prix payé ; photo derrière
  « Ajouter une preuve (facultatif) ». Une preuve fournie reste revérifiée par le serveur.
- Migration 0008 (+ rollback) ; 0005 inchangée ; aucune donnée existante modifiée.
- Effacement des preuves (ticket, compte, file d'effacement) vérifié par un test d'intégration.
- Vérifié : tests unitaires (780), intégration (26/26, deux fois), vrai navigateur FR et EN.

## V1 — Phase 5 : Politiques, gel de l'ancien moteur, consentement (fait)

- Page Politiques V1 en lecture seule, FR/EN, depuis `DealScan_CA_V4.json` (non modifié). Phrases courtes traduites à
  l'affichage ; non traduits : « Best Buy Affaires », « Decathlon Pro », et les 25 notes (montrées en français).
- Ancien moteur gelé en V1 (25 fonctions serveur, 3 routes de travail, 2 pages) ; rien supprimé :
  `docs/V1_LEGACY_FREEZE.md`.
- Profil V1 : réglages, export et suppression par le serveur (schéma V1).
- Consentement : bouton Google grisé sans la case ; toute fonction de données V1 exige un consentement enregistré
  (18 fonctions) ; écran de consentement (accepter = heure du serveur + audit ; refuser = suppression du compte).
- Pas de migration. Vérifié : tests unitaires (810), intégration (27/27), vrai navigateur FR et EN, build.

## V1 — Phase 7 : Price Protect simulé (fait)

- Migration 0009 (+ rollback) : marques, offres (budget plafonné), baisses, coupons / cartes cadeaux fictifs.
- Parcours : outil de test → notification FR/EN → écran de choix (définitif, montant net affiché) → coupon
  plein écran (Code 128 maison, hors ligne, Wake Lock) ou carte cadeau → Wallet « Économies » / « Coupons ».
- Marque fictive « Marque Test » ; bannière locale facultative dans `public/brands-local/` (non versionnée).
- Vérifié : tests unitaires (840), intégration (28/28), vrai navigateur FR et EN, build.

## V1 — Phase 6a : OCR prêt pour un vrai test (fait, aucun appel réel)

- Reconnaissance tolérante des 43 enseignes CA V4 (alias à part dans `src/lib/v1/merchant-aliases.ts`).
- Contrôles : date plausible, total cohérent (tolérance 5 ¢), SKU (chiffres ; 8 chiffres chez Best Buy) ; correction d'un seul champ.
- Sortie OCR à schéma strict, refus propre. Banc d'essai sur 17 réponses enregistrées fictives, compteur de jetons.
- Garde-fous : fournisseur simulé par défaut, Sonnet, clé dans `.env.local` seulement, plafond global 1 par jour, lecture réelle verrouillée.

## V1 — Phase 8 : automatisation + correction côté admin (simulation locale)

- A (fait) : l'utilisateur voit seulement « Ticket reçu » ; file « À corriger » réservée aux admins (rôle en base,
  vérifié par le serveur), photo à côté des champs lus, correction d'un champ revalidée, journal d'audit,
  notification admin in-app, « Ticket prêt » neutre, texte provisoire de confidentialité (à faire valider par un avocat).
- B (fait, sans appel réel) : conseil « Reprenez la photo » (image trop petite ou trop sombre, canvas du navigateur,
  sans dépendance, envoi toujours possible) ; point d'extension « deuxième lecture » désactivé
  (`DEALSCAN_OCR_SECOND_PASS=false`, verrouillé dans le code, rien de branché) ; point d'extension « catalogue de SKU »
  (interface + implémentation vide) ; règles par enseigne dans `data/store-rules/store-rules.json` (Best Buy renseigné,
  non confirmé ; les 42 autres « inconnu = non contrôlé »).
- C (fait, simulé) : tâche quotidienne unique (expiration, relevé de prix fictif un par produit et par jour, baisses
  possibles, notifications, rappels, coupons expirés), idempotente, journalisée dans `scheduler_runs` ; route
  `POST /api/v1/scheduler/daily` désactivée par défaut et protégée par un secret de `.env.local` ; bouton
  « Lancer la tâche maintenant » dans les outils de test. Brancher un vrai planificateur : `docs/SCHEDULER.md` (non fait).
- D (fait) : badge vert « Lecture terminée » quand tout est bon ; échéance affichée une seule fois (section
  politique), chaque ligne dit seulement « Surveillé » / « Surveillance terminée » ; indicateur « Preuve ajoutée »
  (ticket et Wallet) ; banc d'essai : % de tickets dans la file admin et % de lignes surveillées.

- Décision du propriétaire (24 déc. 2026) : les 8 choix par défaut de la phase 8 sont gardés, sauf le 3.
  Une lecture refusée (réponse OCR invalide) affiche maintenant « Reprendre la photo » : un clic ouvre
  l'appareil photo, aucun formulaire. Le nouveau scan crée un nouveau ticket ; l'ancien reste, l'utilisateur
  peut le supprimer.

## V1 — Phase 9 : refonte du design « Direction B » (fait, apparence seulement)

- A : jetons de design à un seul endroit (`src/styles.css`, variables `--ds-*` reprises par les variables
  existantes), boutons en pilule (zone tactile ≥ 44 px), mascotte Tiki (`src/components/dealscan/design-b.tsx`),
  étoile à 12 pointes, pièces, confettis, barre du bas flottante avec le Scanner au centre.
  Plus aucune police distante : le lien Google Fonts a été retiré ; Sora et Inter sont utilisées si elles sont
  installées sur l'appareil, sinon la pile système.
- B : accueil (héros violet, slogan, aperçu de l'offre de la marque), scanner (cadre de visée), tickets
  (en-tête à encoches, pastilles : vert doux, bleu-gris neutre, turquoise doux, gris).
- C : choix Price Protect (carte marque turquoise, bannière en arche, étoile « +bonus », bouton violet), écran
  « Bravo ! » juste après le choix d'un coupon (code-barres FICTIF et mention conservés), coupon en billet à
  encoches, Wallet en deux onglets avec une bulle d'astuce.
- D : politiques, profil, confidentialité, notifications, connexion avec les mêmes jetons ; admin sobre en trois
  colonnes (file, photo, champs) avec « Valider » et « Passer ». Tiki n'apparaît jamais dans l'admin ni sur un
  écran d'erreur ou de lecture refusée.
- Bannière de marque : le fichier local de `public/brands-local/` (ignoré par git) s'il existe, sinon un cadre
  neutre « Bannière de la marque ».
- Accessibilité : contraste AA (le turquoise vif, le vert et le rose ne servent jamais de texte sur fond clair),
  focus visible, mouvement coupé avec `prefers-reduced-motion`.

### Polices Sora et Inter en local (sans dépendance, non fait)

1. Télécharger soi-même les fichiers WOFF2 (licence SIL Open Font License) : Sora 800, Inter 400/500/600.
2. Les déposer dans `source/public/fonts/` (par ex. `Sora-ExtraBold.woff2`, `Inter-Regular.woff2`...).
3. Ajouter dans `src/styles.css`, après les `@import`, un bloc `@font-face` par fichier, par exemple :
   `@font-face { font-family: "Sora"; font-weight: 800; font-display: swap; src: url("/fonts/Sora-ExtraBold.woff2") format("woff2"); }`
   Les jetons `--ds-font-display` et `--ds-font-text` les utilisent alors automatiquement.

## V1 — Phase 10 : refonte visuelle selon les maquettes du fondateur (fait, apparence seulement)

- Couleurs relevées sur les maquettes (fond #F7F0FE, texte #1A0964, violet #7C0CFC, dégradé du D #B46CFA → #34067F),
  cartes blanches ou lilas, ombres légères, coins arrondis modérés ; polices système.
- « D » dessiné en code (`src/components/dealscan/brand-d.tsx`) avec un trait de lumière animé, coupé par
  `prefers-reduced-motion`. En-tête : carré D, « DealScan », feuille d'érable, cloche, initiales.
- Barre du bas : Accueil, Scanner, Mes tickets, Wallet, Politiques ; libellés toujours visibles.
- Accueil (« Bonjour » + prénom si connu, grand D = bouton de scan, « À confirmer en magasin »), Scanner,
  Mes tickets (filtres), Wallet (carte violette, « Remboursements obtenus », coupons en dessous), Politiques.
- Mascotte Tiki, étoiles, pièces et confettis retirés des écrans utilisateur (le fichier `design-b.tsx` reste,
  non utilisé, en attendant un accord écrit pour le supprimer).
- Pastilles d'enseigne et photos de produit : fichiers locaux `public/brands-local/stores|products/<slug>`
  (ignorés par git), sinon une lettre ou une icône neutre. Maquettes : `docs/design-reference/` ignoré par git.
- Phase 10b (fidélité) : couleurs relevées pixel par pixel sur les maquettes ; le D avec son faisceau aussi dans la
  carte Wallet ; barre du bas en 5 colonnes égales ; mentions obligatoires gardées en petit.

## Avant le lancement (à faire)

- Réserver le bouton « Lancer la tâche maintenant » (outils de test) à l'admin ; aujourd'hui tout compte local
  peut l'utiliser en simulation (rappel dans le code de `DailyTaskTool` et de `runDailyTaskNowV1`).
- Price Protect : la mention « Valable dans les 14 jours suivant l'achat » utilise la valeur par défaut de la
  phase 7 ; lire la fenêtre de chaque offre (`window_days`) avant le lancement.
- Polices Sora / Inter : à ajouter en local (voir la phase 9) ; aujourd'hui, pile système si absentes.
- Brancher un vrai planificateur (voir `docs/SCHEDULER.md`) et un vrai OCR : accord écrit du propriétaire requis.
- Règles de ticket (format SKU, position de la date) à confirmer sur de vrais tickets ; les 42 autres enseignes
  sont « inconnu = non contrôlé ».
- Catalogue SKU réel et deuxième lecture : seulement des points d'extension aujourd'hui.
- Texte de confidentialité « contrôle manuel » à faire valider par un avocat.
- `bun run dev` qui sort en code 1 sous Windows ; lint global du dépôt encore rouge.

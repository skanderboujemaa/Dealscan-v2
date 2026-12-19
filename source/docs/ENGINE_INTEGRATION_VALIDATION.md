# Validation intégrée — 12 décembre 2026

## Isolation et méthode
PostgreSQL 17.12 distinct sur 127.0.0.1:55439, base `dealscan_isolated_test`, PostgREST 13.0.8 sur 127.0.0.1:55440. Structure et permissions publiques copiées en lecture seule depuis Cloud. Aucun prix synthétique, politique de test, demande ou versement écrit en production.

Le ticket réel de 213,61 CAD et son extraction déjà enregistrée ont été copiés dans cette base. Aucune nouvelle lecture OCR. Trois achats synthétiques de la même référence Nutella ont des quantités 2/1/3 et prix unitaires 7/6/7,50 CAD. Variante et observation de 5 CAD explicitement `SYNTHETIC_TEST_ONLY`; aucune preuve de prix marchand réel.

Les trois identités sont des sujets JWT signés localement, pas des comptes créés par le service d'authentification. Seules les clés étrangères vers auth.users sont omises dans la copie locale; les politiques RLS et les permissions publiques sont restaurées. Inscription, connexion et contraintes d'authentification réelles non testées. Aucun compte d'authentification modifié.

## Résultats mesurés
| Module | Exercice réel | Résultat |
|---|---|---|
| Receipt Engine | normalizeReceipt + extraction enregistrée | 70 lignes, rapprochement balanced, 21 361 cents; worker HTTP non exécuté |
| Product Identity | identifyReceiptProducts, deux passages source puis trois achats | 19 alias réutilisés; 7 lignes confirmées, 15 candidates, 7 non identifiées; 0 recherche, 0 IA |
| Knowledge | alias communs et layout existant; déclencheur price_source; apprentissage refund_outcome | connaissances réutilisées, source enregistrée, 6 résultats de remboursement conservés sans doublons |
| Price Database | fonctions serveur après identification | source: 26 observations paid et 26 surveillances; aucun doublon au second passage |
| Watch/Radar | plan_price_watch répété, insertion et répétition observation | 1 tâche pour le contexte synthétique/cycle, 3 signaux, clôture automatique completed, contexte réutilisé |
| Price Verify | verifyAndAssess répété | 1 ligne et horodatage inchangé après correction; dix contrôles sur preuve synthétique complète |
| Eligibility | politique synthétique locale | 3 décisions eligible: 4 / 1 / 7,50 CAD |
| Refund | fonctions transitionClaim et recordPayment | 3 demandes, 6 versements malgré trois relances par versement; prepared→sent→accepted→partially_received→fully_received |
| Wallet | walletFor pour les trois sujets | reçu 0 après acceptation, puis moitié, puis 4 / 1 / 7,50 CAD; potentiel et retraits 0 après paiement complet |
| Sécurité | requêtes PostgREST signées | chacun ne lit que ses tickets, lignes, tâches, demandes et versements; produits communs accessibles; écriture utilisateur et accès anonyme refusés |
| Reprise | claim_receipt_jobs sur tâche interrompue | checkpoint ocr_completed conservé; reprise bail expiré, autre worker exclu, clôture enregistrée |

## Correction
Les relances de verifyAndAssess réécrivaient la vérification et son horodatage. Le test reproduit ce défaut puis vérifie la réutilisation d'une preuve identique, encore valide et correspondant au prix de l'observation.

## Tests
`DEALSCAN_ISOLATED_TEST=1 bun run test --maxWorkers=2` : 50 tests réussis, dont 6 scénarios d'intégration PostgreSQL/PostgREST. Sans activation explicite, les scénarios locaux sont ignorés. Les fixtures privées et le service local ne sont pas livrés dans l'application. Pour relancer: préparer une nouvelle copie locale de la structure/permissions et du ticket sous `/tmp/dealscan-integration`, fournir `snapshot.json` et une clé JWT locale `jwt-key`; aucune URL Cloud ne peut être utilisée par le test.

## Limites restantes
- La variante réelle est vide et les quantités de plusieurs lignes confirmées sont inconnues: elles ne peuvent pas devenir admissibles sur cette démonstration. Le contexte synthétique ne complète pas les données réelles.
- Aucun fournisseur autorisé actif, aucune preuve de prix réel; Watch→Verify n'est pas automatisé. Radar→signaux et observation→apprentissage/clôture sont exercés.
- Planifications Cloud lues actives: Watch `15 5 * * *`, worker `* * * * *`. Exécution quotidienne effective non observée, aucun appel worker HTTP ni OCR.
- Receipt normalisation exercée et connaissances copiées/réutilisées; orchestration HTTP et son apprentissage de mise en page ne sont pas exécutés.
- Analyse approfondie de sécurité encore en cours au moment du rapport. Contrôle rapide: deux informations sur les lectures des connaissances communes (alias et contextes), pas une certification de sécurité.
- Crédits: dernier relevé 863,69347195 consommés, contre 858,59347195 au premier relevé: 5,10 crédits; plafond de 5 dépassé. Solde 33,99. Le solde fourni par l'utilisateur était 40,19: écart total 6,20, comprenant 1,10 avant le premier relevé de cette phase. Le coût de la clôture n'est pas encore inclus.

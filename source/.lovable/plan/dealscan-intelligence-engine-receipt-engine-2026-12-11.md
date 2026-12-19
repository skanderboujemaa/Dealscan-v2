# DealScan Intelligence Engine — Receipt Engine

## Livrables

1. **Architecture complète du moteur** dans `docs/INTELLIGENCE_ENGINE.md` : huit modules, Learning Engine, six bibliothèques, tables et relations, flux, fonctions serveur, événements, files, dépendances, caches, erreurs et tests d’acceptation. Les modules futurs resteront explicitement non implémentés.
2. **Fondations de données additives** pour le Receipt Engine : analyses OCR versionnées, lignes de tickets indépendantes, résultats normalisés, checkpoints et mesures, connaissances d’extraction réutilisables, verrous et reprise des tâches. RLS et accès serveur conservés.
3. **OCR réel et remplaçable** via Lovable AI Gateway : texte original conservé, JSON strict, aucune valeur illisible inventée, distinction produits/comptable, rapprochement du total et écarts signalés. Le PDF et les images utiliseront le même contrat de fournisseur.
4. **Pipeline asynchrone durable** : traitement par petits lots, verrous temporaires, checkpoints, tentatives bornées avec repli progressif, reprise des tâches orphelines, idempotence et métriques. Une ligne illisible n’arrêtera pas les autres.
5. **Déduplication métier** après extraction : doublon certain sur identifiants concordants, doublon probable soumis à confirmation, jamais de fusion sur le seul montant. Le SHA-256 reste le contrôle avant OCR.
6. **Fonctionnement visible sans refonte** : les écrans actuels afficheront les véritables états et résultats du Receipt Engine; navigation et design restent inchangés.
7. **Vérifications** : tests des règles OCR/doublons/cohérence/apprentissage, tests de concurrence et de reprise, parcours réel dans l’app, mesures de durée et d’appels. Le test Walmart et le second passage restent conditionnés au ticket réel demandé.

## Technique

- Migration additive Lovable Cloud, GRANT + RLS sur chaque nouvelle table; seules les fonctions serveur écrivent les résultats commerciaux.
- Route planifiée authentifiée sous `/api/public/jobs/`, traitement borné et circuit breaker; aucune tâche déclenchée par un affichage de page.
- Contrats Zod partagés et fournisseur OCR isolé dans un module serveur remplaçable.
- Aucun moteur de prix, d’admissibilité ou de remboursement ne sera simulé.

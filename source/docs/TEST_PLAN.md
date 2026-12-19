# Plan de tests

Résultats chronométrés du vrai ticket Walmart : `docs/RECEIPT_ENGINE_VALIDATION.md`.

## Tests automatisés
`bunx vitest run` :
- `src/test/business-rules.test.ts` : Wallet, SHA-256, fichiers et import de politiques.
- `src/test/receipt-engine.test.ts` : JSON strict, valeurs inconnues, lignes consécutives, produits pesés, quantités, écarts au cent et doublons certains/probables/absents.
- `src/test/app-routing.test.tsx` : routage de l’application.

## Tests PostgreSQL et sécurité
- Revendication simultanée : le premier worker obtient les tâches, le second zéro.
- Route du scheduler sans jeton : HTTP 401.
- Vérifier RLS entre deux utilisateurs et l’absence d’identifiants personnels dans `receipt_knowledge`.

## Parcours réel Walmart
- Téléverser le ticket fourni dans un compte de test, attendre le scheduler et contrôler enseigne, date, total, nombre de lignes et écart.
- Comparer durée OCR, durée totale et appels IA dans `receipt_analyses.metrics` et `jobs.metrics`.
- Retéléverser le même fichier : refus avant OCR, aucun nouvel appel.
- Traiter le même document avec un autre compte de test : vérifier la réutilisation des connaissances sans partage des tickets.
- Un nouveau ticket réel avec les mêmes références reste nécessaire pour mesurer l’apprentissage produit de bout en bout; il n’est pas simulé.

# Moteur de politiques
Bibliothèque CA V4 (43 enseignes) stockée brute dans policy_imports, puis une ligne versionnée par politique. Validation : src/lib/policy-schema.ts. Compilation et éligibilité : phases 6–7.

## Import d'une bibliothèque (V2)
- Fichier de référence : `data/policies/DealScan_CA_V4.json` (V4.0, 43 fiches : 13 `confirmed_scope`, 30 `confirmed_with_review`).
- `bun scripts/policies/import-library.ts <fichier> --report` affiche le rapport de validation ; sans `--report`, le script imprime le SQL. Il ne se connecte à aucune base.
- Le SQL tient en une transaction : fichier brut dans `policy_imports` (statut `staging`, une seule fois par contenu), enseignes créées si absentes, une ligne par `(external_id, version)` dans `policies`, `automatic_eligibility_enabled = false` partout. Relancé, il ne change rien ; une même version au contenu différent annule tout.
- À n'appliquer que sur une base jetable : `psql -v ON_ERROR_STOP=1 -f import.sql`.
- Null ou absent = inconnu ; `channels: []` = canaux inconnus ; `exclusions: null` = exclusions inconnues.
- Champs V4 conservés : `max_adjustments`, `member_days`, `electronics_days`, `sale_purchase_days`, `excluded_regions` et la garantie concurrentielle distincte (`competitor_days`, `competitor_window`, `competitor_bonus_fraction`, `competitor_conditions`). Ils sont affichés, mais le moteur ne les applique pas encore.

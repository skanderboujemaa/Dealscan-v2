# Règles commerciales (implémentées)
- Aucun prix inventé ; aucune donnée fictive.
- Potentiel ≠ reçu ; catégories Wallet exclusives (src/lib/wallet.ts, testé).
- Doublon exact = même empreinte SHA-256 pour le même utilisateur → refusé.
- Import de politiques : jamais d'éligibilité automatique ; champ null = inconnu.
- OCR : aucune valeur illisible inventée; texte original conservé; toutes les lignes comptabilisées; produits pesés sur deux lignes rapprochés sans double comptage.
- Deux achats avec le même montant ne sont jamais fusionnés; doublon probable = confirmation obligatoire.
- Toute interruption après OCR conserve le checkpoint; aucun second appel OCR si le résultat structuré est déjà persisté.

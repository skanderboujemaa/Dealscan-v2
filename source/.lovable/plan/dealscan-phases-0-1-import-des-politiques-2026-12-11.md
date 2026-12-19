# DealScan — Phases 0 & 1 (+ import des politiques)

Le cahier des charges couvre 14 phases ; on ne peut pas tout livrer d'un coup. Comme le demande la spec, on commence par la phase 0 (architecture) et la phase 1 (fondations), plus l'import de votre bibliothèque de 43 politiques canadiennes, déjà disponible. Chaque phase suivante sera planifiée et validée séparément.

## Ce que vous verrez à la fin

- Inscription, connexion, vérification du courriel, mot de passe oublié, déconnexion (email + Google ; Apple plus tard, une fois configuré).
- Après connexion, l'app s'ouvre sur **Scanner** : logo, « Un ticket scanné, des dollars à la clé. », un seul bouton « Scanner un ticket » qui propose les 3 choix.
  - Photo et téléchargement (JPEG, PNG, PDF) : le fichier est vérifié, son empreinte calculée, les doublons refusés, puis stocké en privé et un ticket créé avec le statut « En attente d'analyse ». La lecture OCR arrive en phase 2.
  - Import par email : affiché « Bientôt disponible » (non activé tant que non fonctionnel).
- Barre du bas à 5 onglets : Accueil, Scanner, Mes tickets, Wallet, Politiques.
- **Mes tickets** : liste réelle des tickets déposés et leur statut ; états vides soignés.
- **Wallet** : structure des catégories (potentiel, admissible, à confirmer, en cours, reçu) à 0 $, sans aucune donnée fictive.
- **Politiques** : les 43 enseignes consultables, recherche, filtres (pays, canal, statut), fiche détaillée avec délais, conditions, exclusions, mode de remboursement, procédure, sources officielles, date de vérification ; inconnus clairement indiqués et politiques non confirmées signalées en orange.
- **Accueil** : sections éditoriales vides prêtes pour la phase 11.
- En-tête : icônes Notifications et Profil ; Profil/Paramètres avec pays, province, langue, devise, fuseau, notifications, confidentialité, export et suppression du compte.
- Design premium violet, mode clair/sombre, mobile d'abord.

## Détails techniques

- Stack : TanStack Start + React + TypeScript strict + Tailwind + TanStack Query, sur Lovable Cloud (base, auth, stockage privé, fonctions serveur).
- Tables : `profiles`, `user_roles` (admin séparé), `receipts` (empreinte SHA-256 unique par utilisateur, statut, chemin de stockage), `jobs` (file durable avec statut, tentatives, échéance — pour ne jamais rester bloqué), `merchants`, `policies` (versionnées, statut, eligibility auto désactivée par défaut), `policy_rules`, `policy_imports` (staging → validation → activation), `audit_log`.
- RLS sur toutes les tables ; bucket `receipts` privé, accès par utilisateur.
- Import du JSON V4 en mode staging avec validation de schéma, puis activation en lecture publique.
- Abstraction fournisseurs OCR/IA définie (interfaces) pour la phase 2.
- Tests Vitest : détection de doublons, import/validation des politiques, règles d'affichage Wallet (potentiel ≠ reçu).
- Docs dans le dépôt : README, ARCHITECTURE, DATABASE, BUSINESS_RULES, POLICY_ENGINE, SECURITY, TEST_PLAN, DEVELOPMENT_STATUS (les autres créées au fil des phases).
- PWA et compatibilité Capacitor : prévues, activées plus tard.

## Phases suivantes (aperçu)

2 OCR et pipeline · 3 identification produits · 4–5 prix et surveillance · 7 admissibilité · 8–10 opportunités, réclamations, Wallet · 11 Accueil · 12 admin · 13 tests réels (Walmart) · 14 stores.
Note : la recherche de prix réels (phases 4–5) nécessitera des sources externes (API ou scraping autorisé) avec un coût à valider avec vous.

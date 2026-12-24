# Schéma V1 compact (phase 1)

Fichiers (à appliquer dans l'ordre ; rollback dans l'ordre inverse) :

- `db/v1/migrations/0001_v1_core.sql` et `db/v1/rollback/0001_v1_core.sql` : 14 tables ;
- `db/v1/migrations/0002_v1_privacy.sql` et `db/v1/rollback/0002_v1_privacy.sql` : Loi 25 (15e table `file_deletions`).

## Règles d'application

**Base neuve uniquement.** La migration refuse de s'appliquer si l'ancien moteur, ou une V1, est déjà présent.
L'ancien moteur (61 tables, `drizzle/migrations`) est **gelé** : rien n'est supprimé, rien n'y est appliqué. À
utiliser seulement sur une base jetable tant que la V1 n'est pas validée. L'app actuelle lit encore l'ancien
schéma ; elle passera à la V1 au fil des phases suivantes.

## 14 tables

| Table | Rôle |
| --- | --- |
| `v1_settings` | Plafonds OCR : global par jour (**0 par défaut = fermé**) et par utilisateur par jour (3 par défaut) |
| `profiles` | Langue, région, membre (null = inconnu), consentements horodatés (confidentialité, transfert OCR) |
| `merchants`, `policies` | Enseignes (avec alias de nom) et politiques CA V4 ; lecture publique |
| `receipts`, `receipt_analyses`, `receipt_items` | Ticket, lecture versionnée, lignes (SKU, prix en cents, valeurs de première lecture) |
| `watches` | Une surveillance par ligne achetée, avec la date limite |
| `price_checks` | Prix vu par le client : `source = 'user_declared'` imposé, jamais « vérifié » |
| `opportunities` | Résultat du serveur (une par surveillance) ; montant potentiel |
| `refund_declarations` | Remboursement déclaré par le client, avec preuve ; le dernier fait foi |
| `notifications` | Codes + paramètres, traduits par l'app (FR/EN) |
| `ocr_usage` | Compteur de lectures par utilisateur et par jour |
| `audit_log` | Journal ; l'auteur devient NULL à la suppression du compte |

## Garanties

Chacune est testée sur une base Supabase locale par `src/test/v1-schema.integration.test.ts`.

- **Suppression du compte :** toutes les lignes personnelles disparaissent (cascade). Les fichiers du stockage sont
  supprimés par le serveur, **après** la base (phase 2).
- **Accès du navigateur :** il lit seulement ses propres lignes et n'écrit rien. Toutes les écritures passent par le
  serveur. Exception : le dépôt de fichiers dans son propre dossier des buckets privés `receipts` et `proofs`.
- **Lecture OCR :** `v1_reserve_ocr` réserve une lecture avant l'appel payant et applique les deux plafonds de
  façon atomique.
- **Wallet :** `v1_wallet` calcule des cases exclusives. Le potentiel n'est jamais « reçu ». « Reçu » = montant
  déclaré (`declaredOnly: true`). Retrait toujours 0.

## Tester sur une base locale jetable

Prérequis : Supabase CLI démarré sur une base vide (`supabase db reset`).

```bash
DEALSCAN_V1_DB_TEST=1 DEALSCAN_V1_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres bunx vitest run src/test/v1-schema.integration.test.ts
```

Le test refuse toute adresse autre que 127.0.0.1 ou localhost, et retire le schéma à la fin.

Le rollback ne retire pas les buckets de stockage : Supabase interdit leur effacement direct en SQL.

## 0002 — Loi 25 minimum

- **Consentements :** le formulaire d'inscription transmet `privacy_accepted` (obligatoire) et
  `ocr_transfer_accepted` (facultatif). Le déclencheur d'inscription les recopie dans `profiles` avec l'heure de
  la base.
- **Conservation** (décision du propriétaire, 19 déc. 2026) :
  - un ticket est gardé jusqu'à la date limite d'ajustement la plus tardive de ses lignes, ou 30 jours après
    l'envoi si elle est inconnue (`v1_receipt_delete_after`) ;
  - ensuite, `v1_purge_expired_receipts` efface **tout**, même une réclamation en cours et l'historique du Wallet
    lié.
- **File d'effacement :** chaque ticket, prix vu ou remboursement effacé place son fichier dans `file_deletions`,
  dans la même transaction. Le serveur efface ensuite les fichiers (`src/lib/v1/privacy.server.ts`) et garde en
  file ceux dont l'effacement a échoué.
- **Suppression du compte :** la base d'abord, les fichiers ensuite. Vérifié avec la vraie authentification et le
  vrai stockage Supabase locaux.
- **Export :** `v1_export_user` renvoie toutes les tables personnelles.

**Pas encore branché :** la purge n'est pas planifiée (workers fermés), et l'app ne lit pas encore la V1.


## 0003 — Prix en ligne relevés (fournisseur automatique)

- **Tables 16 à 18 :** `price_provider_budget` (fermé par défaut, `cap_cents` ≤ 1000, `max_products` ≤ 20),
  `price_reading_reservations` (une par produit et par jour), `online_price_readings` (prix en ligne relevé, CAD,
  date, source ; donnée publique par produit, aucune donnée personnelle).
- **Opportunités :** `price_check_id` devient facultatif ; `online_reading_id` ajouté ; au plus une source.
- **Fonctions (serveur seulement) :** `v1_reserve_price_reading` (atomique : fermé, déjà relevé aujourd'hui, limite
  de produits, budget épuisé → arrêt automatique) et `v1_settle_price_reading` (débit = max(estimation, coût annoncé)).
- **RLS :** aucun accès pour le navigateur.
- **Rollback :** efface les opportunités issues d'un relevé en ligne, puis retire 0003.
- Test bout en bout optionnel via PostgREST local : ajouter `DEALSCAN_V1_API_URL=http://127.0.0.1:54321` et
  `DEALSCAN_V1_SERVICE_KEY=<clé service locale de démonstration>` à la commande ci-dessus.

Voir `docs/PRICE_PROVIDER.md`.

## 0004 — Lecture de ticket atomique et session active

- `v1_save_receipt_analysis(receipt, payload)` (serveur seulement) : lecture, lignes, surveillances, champs du ticket
  et journal en une transaction ; jamais deux fois pour un même ticket ; tout ou rien.
- `receipt_session_active()` : même contrôle que l'ancien moteur ; le middleware d'authentification refuse un jeton
  dont la session a été révoquée.
- Le serveur décide (`src/lib/v1/receipt-v1.ts`) : enseigne par nom ou alias exact, surveillance seulement pour une
  ligne produit avec SKU et prix, délai CA V4 (statut de membre inconnu → délai membre, « à confirmer »).

## 0005 — Déclaration du client (demande, refus, remboursement obtenu avec preuve)

- `v1_declare_refund(user, opportunity, status, amount_cents, proof_path)` : serveur uniquement (service_role),
  propriétaire uniquement, tout ou rien, journal `refund.declared`.
- Statuts déclarables : `claim_in_progress`, `rejected`, `refund_received` ; jamais depuis `expired` ou `not_eligible`.
- `refund_received` exige une preuve dans `proofs/<client>/<opportunité>/<empreinte>.<ext>` (le serveur la revérifie :
  taille et empreinte) et un montant > 0, au plus ce qui a été payé pour la ligne (prix unitaire × quantité, 1 si
  inconnue). Une correction ajoute une déclaration : la dernière fait foi.
- Le Wallet (`v1_wallet`, 0001) compte « reçu » = montant DÉCLARÉ par le client ; rien n'est retirable.
- Un relevé de prix ne modifie jamais une demande, un refus ou un remboursement déclarés.
- Rollback : `db/v1/rollback/0005_v1_refund_declaration.sql`.

## 0006 — Rappel dans l'app après une demande en magasin

- Nouveau type de notification `refund_reminder` : « Avez-vous obtenu votre remboursement ? Oui / Non ».
- `v1_refund_reminders(user)` : serveur uniquement (service_role). Crée le rappel des demandes « faites en magasin »
  depuis au moins 1 jour (heure de la base). Un seul rappel par demande (clé de déduplication), aucun si le client a
  coupé les notifications.
- Appelée quand le client ouvre l'app (lecture des notifications). Aucun worker, aucun planificateur, aucun courriel.
- Rollback : `db/v1/rollback/0006_v1_refund_reminder.sql`. Il n'efface aucune ligne ; l'ancienne contrainte revient en
  NOT VALID.

## 0007 — Remboursement en magasin uniquement : rappel sans « demande faite »

- `v1_refund_reminders(user)` est remplacée : rappel 1 jour après la première notification de baisse possible, si
  aucune déclaration n'existe ; un second et dernier rappel 3 jours après une réponse « Pas encore ».
- `v1_answer_reminder(user, notification, answer)` : serveur uniquement ; une seule réponse par rappel
  (`yes`, `refused`, `not_yet`), journal `reminder.answered`. « Le magasin a refusé » devient ensuite la
  déclaration de refus du client (`v1_declare_refund`, 0005).
- Le serveur n'accepte plus de nouvelle « demande faite » (`claim_in_progress`). Les lignes existantes ne sont ni
  converties ni effacées : l'app les affiche comme une baisse possible, à confirmer en magasin.
- Rollback : `db/v1/rollback/0007_v1_store_only_reminder.sql` (remet la fonction de 0006, n'efface aucune ligne).

## 0008 — Preuve facultative pour un remboursement déclaré

- `v1_declare_refund` est remplacée (même signature ; 0005 inchangée) : la preuve n'est plus exigée. Le montant reste
  obligatoire, > 0 et au plus ce qui a été payé pour la ligne.
- Une preuve fournie doit être dans `proofs/<client>/<opportunité>/<empreinte>.<ext>` ; le serveur la revérifie
  (taille, empreinte) avant l'appel. Même montant sans nouvelle preuve : « unchanged », la preuve déjà déposée reste.
- Effacement : inchangé (0002). Une preuve existante part dans la file d'effacement avec le ticket, le compte ou la
  purge ; une déclaration sans preuve n'y ajoute rien.
- Aucune ligne existante n'est modifiée. Rollback : `db/v1/rollback/0008_v1_optional_proof.sql` (remet la règle de
  0005, n'efface aucune ligne).

## 0009 — Price Protect SIMULÉ (marque, coupon ou carte cadeau)

- Tables : `brands` (nom, logo `/brands/…`, couleur, `is_demo`), `protection_offers` (marque, enseigne, fenêtre de
  14 jours, baisse, carte cadeau, coupon, validité du coupon, budget plafonné et réservé, `simulated` obligatoire),
  `protection_offer_products` (produits visés par SKU, jamais par nom), `protection_events` (baisse d'une ligne de
  ticket, choix définitif), `protection_rewards` (code `FICTIF-C-…` ou `FICTIF-G-…`, état disponible / utilisé /
  expiré, expiration ; NULL = inconnue). Notification `price_protect`.
- Fonctions (service_role, une transaction chacune) : `v1_simulate_price_protect` (réserve la valeur maximale sous
  verrou, refuse au-delà du budget), `v1_choose_protect` (idempotent et définitif ; carte cadeau = la différence est
  rendue au budget), `v1_mark_reward_used` (déclaré par la cliente), `v1_expire_rewards` (à l'ouverture de l'app).
- Aucun hasard : codes tirés d'une séquence ; offre choisie par ordre fixe.
- Loi 25 : `v1_export_user` inclut baisses et coupons ; tout part avec le compte. Supprimer le ticket laisse le
  coupon à la cliente (lien vers la ligne mis à NULL).
- Rollback : `db/v1/rollback/0009_v1_price_protect.sql` (retire 0009, remet l'export de 0002).

## 0010 — OCR prêt pour un vrai test (aucun appel réel)

- `receipt_checks` : contrôles échoués après lecture (`merchant`, `purchase_date`, `total`, `sku`), avec la valeur lue.
  Ticket « à vérifier » (ou « enseigne à confirmer ») ; l'utilisateur corrige UN champ via `v1_correct_receipt_check`
  (valeur revalidée par le serveur, surveillances recalculées). Aucune surveillance sur une date, une enseigne ou un SKU
  encore à vérifier ; un total incohérent est signalé sans bloquer les lignes.
- Jetons OCR : `receipt_analyses.input_tokens / output_tokens` et cumul par jour dans `ocr_usage`.
- Plafond global quotidien : `v1_settings.ocr_global_daily_limit` = 1 par défaut (0 avant 0010) ; 3 lectures par
  utilisateur et par jour inchangées.
- `v1_save_receipt_analysis` (remplacée) enregistre aussi contrôles et jetons, et refuse « terminé » avec un contrôle ouvert.
- Loi 25 : les contrôles sont dans l'export et partent avec le compte.
- Rollback : `db/v1/rollback/0010_v1_ocr_checks.sql` (remet 0004 et l'export de 0009, plafond à 0).

## 0011 — File de correction admin, planificateur simulé, expiration

- `profiles.is_admin` : drapeau en base, **faux par défaut** ; aucune fonction ne permet à un utilisateur de se
  l'attribuer. En local : `scripts/v1/grant-admin-local.ps1 -Email <compte>` (voir LOCAL_WINDOWS.md).
- L'utilisateur ne corrige plus sa lecture : un ticket douteux (enseigne inconnue ou ambiguë, date ou SKU douteux)
  affiche seulement « Ticket reçu » et entre dans la file « À corriger » (`receipt_checks` ouverts, table de 0010).
- Déclencheur `v1_receipt_check_queued` : une notification in-app `admin_review` par admin et par ticket (aucun courriel).
- `v1_admin_log_open(admin, ticket)` : journalise chaque ouverture (`admin.receipt_opened`).
- `v1_admin_correct_check(admin, contrôle, payload)` : refuse un non-admin, applique la correction de 0010 (valeur
  revalidée par le serveur, surveillances recalculées), journalise `admin.check_corrected` (valeur lue, ancienne,
  nouvelle) et envoie à l'utilisateur une notification neutre `receipt_ready` seulement si le ticket est terminé
  avec au moins un article surveillé.
- `scheduler_runs` : journal des exécutions de la tâche quotidienne (début, fin, compteurs, erreurs ; aucune donnée
  personnelle).
- `v1_expire_after_deadline(jour)` : à la fin de la fenêtre de politique, la surveillance expire et une baisse possible
  jamais déclarée expire ; les rappels s'arrêtent. Idempotente.
- Rollback : `db/v1/rollback/0011_v1_admin_queue_scheduler.sql`.


# Schéma V1 compact (phase 1)

Fichiers :

- migration : `db/v1/migrations/0001_v1_core.sql` ;
- retour arrière (rollback) : `db/v1/rollback/0001_v1_core.sql`.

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

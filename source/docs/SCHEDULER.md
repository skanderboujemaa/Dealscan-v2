# Tâche quotidienne V1 et planificateur (phase 8 C)

État : **simulation locale seulement, aucun planificateur branché.** Rien ne s'exécute tout seul.

## Ce que fait la tâche (une seule, `runDailyTask`)

1. Expiration (`v1_expire_after_deadline`) : à la fin de la fenêtre de politique (30 jours, 60 pour les membres chez
   Best Buy), la surveillance expire et une baisse possible jamais déclarée expire. Les rappels s'arrêtent.
2. Relevé de prix SIMULÉ : produits surveillés regroupés par enseigne ; un relevé par produit et par jour, plafond
   existant (`price_provider_budget`, ligne `simulated_local` créée seulement par les données de départ locales).
   Prix fictifs : `data/simulated-prices/daily.json`.
3. Baisses possibles « à confirmer en magasin » et notifications (une par relevé et par achat).
4. Rappels (`v1_refund_reminders`) : 1 jour après la baisse possible ; 3 jours après une réponse « Pas encore ».
   Jamais après l'expiration. L'heure des rappels est celle de la base.
5. Coupons Price Protect expirés (`v1_expire_rewards`).

Idempotente : la relancer le même jour ne crée aucun doublon. Une exécution « en cours » depuis moins de 15 minutes
bloque un second lancement. Chaque exécution est journalisée dans `scheduler_runs` (début, fin, compteurs, codes
d'erreur ; aucune donnée personnelle).

## Lancer à la main (local)

Détail d'un ticket → « Outils de test (simulation) » → « Lancer la tâche maintenant ». Le jour décalé simule une date
future (par exemple +31 pour voir l'expiration).

## Point d'entrée pour un planificateur

`POST /api/v1/scheduler/daily` avec l'en-tête `Authorization: Bearer <secret>`.

| Variable (dans `source/.env.local` seulement) | Défaut | Effet |
|---|---|---|
| `DEALSCAN_SCHEDULER_ENABLED` | `false` | seule la valeur `true` ouvre la route (sinon 503) |
| `DEALSCAN_SCHEDULER_SECRET` | vide | 32 caractères au moins (sinon 503) ; comparé à temps constant (sinon 401) |

La route refuse aussi hors simulation locale (503) : le relevé réel n'est pas branché.

## Brancher plus tard un vrai planificateur (NON fait)

À faire seulement après accord écrit, une fois un vrai fournisseur de prix autorisé.

**Option 1 — cron de l'hébergeur** (le plus simple) : une tâche quotidienne qui appelle la route.

```bash
curl -fsS -X POST -H "Authorization: Bearer $DEALSCAN_SCHEDULER_SECRET" https://<hôte>/api/v1/scheduler/daily
```

Choisir une heure creuse (par exemple 04 h 17, heure de Toronto) ; le secret est stocké dans les secrets de l'hébergeur.

**Option 2 — Supabase `pg_cron` + `pg_net`** : nouvelle migration numérotée (avec rollback) qui crée la tâche ; le
secret est rangé dans Supabase Vault, jamais dans le SQL versionné.

```sql
-- Exemple à adapter, NON appliqué :
SELECT cron.schedule('dealscan-daily', '17 9 * * *',  -- 09 h 17 UTC = 04 h 17 à Toronto (heure normale)
  $$ SELECT net.http_post(
       url := 'https://<hôte>/api/v1/scheduler/daily',
       headers := jsonb_build_object('Authorization', 'Bearer ' ||
         (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'dealscan_scheduler_secret'))
     ) $$);
```

Avant de brancher : un fournisseur de prix réel autorisé, un plafond de dépense vérifié, une alerte sur une exécution
`failed` dans `scheduler_runs`.

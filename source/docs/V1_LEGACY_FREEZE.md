# Gel de l'ancien moteur en V1 (phase 5)

Avec `DEALSCAN_DATA_MODEL=v1`, l'ancien moteur est **inaccessible**. **Rien n'est supprimé** : tout le code reste en
place et refonctionne si le modèle redevient `legacy` (valeur par défaut). Aucune donnée n'est effacée.

Mécanisme : `src/lib/legacy-freeze.ts`.
- `legacyOnly` : middleware placé **avant** l'authentification sur chaque fonction serveur ancienne ; en V1 il lève
  `legacy_frozen` sans rien lire ni écrire.
- `legacyFrozenResponse()` : en V1, les routes HTTP de travail répondent `503` avant toute autre vérification.

## Fonctions serveur gelées (25)

| Fichier | Fonctions |
| --- | --- |
| `src/lib/account.functions.ts` | exportMyData, deleteMyAccount |
| `src/lib/cost.functions.ts` | getCostDashboard |
| `src/lib/home.functions.ts` | getMyHome |
| `src/lib/monitoring-pilot.functions.ts` | getMonitoringPilot, selectMonitoringPilot |
| `src/lib/opportunities.functions.ts` | les 7 fonctions (notifications, opportunités, remboursements reçus) |
| `src/lib/pe10.functions.ts` | getPeAdmission, getPeSimulatedPlan, revokePeMonitoring |
| `src/lib/receipts.functions.ts` | les 8 fonctions (préparer, enregistrer, relancer, surveillances, supprimer, corriger…) |
| `src/lib/wallet.functions.ts` | getMyWallet |

## Routes de travail gelées (503 en V1)

`/api/public/jobs/process-receipts`, `/api/public/jobs/launch-pilot`, `/api/public/jobs/identify-pilot`
(déjà en pause par leurs propres variables ; le gel s'ajoute, il ne remplace rien).

## Pages

- `/remboursements/$opportunityId` et `/admin/couts` : avis « page gelée » en V1 (aucune fonction ancienne appelée).
- `/politiques` et `/politiques/$policyId` : en V1, lues depuis `data/policies/DealScan_CA_V4.json` (fichier non
  modifié, empreinte vérifiée par un test) ; la requête sur l'ancienne table `policies` n'est plus faite.
- `/profil` : en V1, profil servi par le serveur (`getMyProfileV1`, `updateMyProfileV1`) ; export et suppression du
  compte passent par le schéma V1 (`exportMyDataV1`, `deleteMyAccountV1` : la file d'effacement efface tickets et
  preuves). L'ancien formulaire (écriture directe depuis le navigateur) n'est plus utilisé en V1.
- Accueil, Scanner, Tickets, Détail, Wallet, Notifications : déjà servis par la V1 depuis les phases 2 à 4.

## Non gelé (volontairement)

- Le code des anciennes pages reste importé par les routes (pour le mode `legacy`) ; il n'est pas exécuté en V1.
- Fichiers, tables et migrations de l'ancien moteur : inchangés, non supprimés.

# DealScan Intelligence Engine — schéma technique

## 1. État et limites

Le Receipt Engine est le premier moteur métier branché au pipeline durable. Les moteurs Produits, Prix, Surveillance, Admissibilité, Opportunités, Réclamations et Remboursements sont spécifiés ci-dessous mais ne sont pas simulés. Le Wallet conserve ses règles existantes : aucun montant potentiel n'est un montant reçu.

## 2. Modules et responsabilités

| Module | Responsabilité | État |
|---|---|---|
| Receipt Engine | SHA-256, stockage privé, OCR, extraction stricte, normalisation, cohérence, doublons métier | Implémenté |
| Product Identification Engine | Identifiants exacts, références marchandes, variantes, statuts VERIFIED/PROBABLE/AMBIGUOUS/NOT_IDENTIFIED/INVALIDATED | Phase 3 |
| Price Discovery Engine | Sources exactes, prix vérifiables, contexte et date de relevé | Phase 4 |
| Price Monitoring Engine | Relevés planifiés, déduplication mutualisée, historique et baisses | Phase 4 |
| Eligibility Engine | Toutes les conditions et exceptions d'une version de politique; décision déterministe | Phases 6–7 |
| Opportunity Engine | Montants serveur, opportunités admissibles ou présumées, idempotence | Phase 8 |
| Claim & Refund Engine | Fiches, justificatifs, réclamations, remboursements confirmés | Phases 9–10 |
| Wallet Engine | Catégories exclusives, suivi des montants, aucun retrait sans prestataire licencié | Calcul livré, évolutions phase 10 |
| Learning Engine | Associations validées, réutilisation, corrections, invalidation, métriques | Base Receipt livrée; extensions par phase |

## 3. Bibliothèques cumulatives

- **Receipt Library** : `receipt_analyses`, `receipt_items`, `receipt_knowledge`; texte OCR privé, lignes, méthodes et connaissances de mise en page.
- **Product Knowledge Library** : produits canoniques, GTIN, variantes, références par enseigne et historique de validation (phase 3).
- **Source Library** : URL et méthodes d'extraction validées, domaine, région, canal et état (phase 4).
- **Price History Library** : relevés datés et contextualisés; deux prix incompatibles ne sont jamais mutualisés (phase 4).
- **Commercial Policy Library** : `policies`, `policy_imports`; versions et conditions inconnues conservées.
- **Refund Knowledge Library** : procédures et résultats de réclamations anonymisés et validés (phases 9–10).

## 4. Modèle de données du Receipt Engine

```text
receipts 1 ─── n receipt_analyses 1 ─── n receipt_items
    │                  │
    │                  └── checkpoint, provider, model, raw_ocr_text,
    │                      extracted, normalized, reconciliation, metrics
    │
    ├── business_fingerprint, duplicate_of_id, duplicate_status
    ├── normalized_data, analysis_version, ocr_completed_at
    │
    └── 1 ─── n jobs 1 ─── n job_events
                  │
                  ├── attempts, max_attempts, run_after, deadline_at
                  ├── lease_owner, lease_expires_at, checkpoint
                  └── idempotency_key, metrics, next_action

receipt_knowledge : connaissances validées, versionnées et sans données personnelles
engine_controls   : état actif/en pause, motif et reprise du worker
```

- `receipt_analyses` conserve une version courante par ticket; chaque relecture explicite crée une version.
- `receipt_items` possède son propre statut. Une ligne inconnue n'invalide pas les autres lignes.
- Les montants JSON sont des entiers en cents; les colonnes relationnelles sont en unités monétaires `numeric`.
- `receipt_knowledge` ne contient ni texte de ticket, ni identifiant utilisateur, ni transaction. Seules les règles déterministes validées sont partagées.
- Les politiques RLS donnent SELECT au propriétaire pour analyses, lignes et événements. Les écritures passent par le serveur privilégié après authentification ou authentification du scheduler.

## 5. Flux universel et événements

```text
upload → receipt.created → receipt_ocr queued
     → knowledge.checked → ocr.completed → extraction.validated
     → normalization.completed → duplicate.checked → receipt.completed
```

Chaque événement est persisté dans `job_events` avec checkpoint, durée et détails non sensibles. Les futures phases ajoutent :

```text
receipt.completed → product.identification.requested → product.identified
→ price.discovery.requested → price.verified → monitoring.activated
→ price.drop.detected → eligibility.evaluated → opportunity.created
→ claim.prepared → refund.confirmed → wallet.reconciled
```

Les événements sont des enregistrements durables, pas des appels depuis le navigateur. Les futures files utilisent une clé d'idempotence par ressource et opération.

## 6. Ordre de traitement

1. Valider type et taille; calculer SHA-256 côté client et le revérifier côté serveur.
2. Refuser le doublon exact avant OCR; enregistrer le fichier privé et une tâche idempotente.
3. Consulter les connaissances Receipt validées; mesurer les réutilisations.
4. Télécharger le fichier côté serveur et appeler le fournisseur OCR remplaçable.
5. Conserver le texte original; valider le JSON strict; `null` signifie inconnu.
6. Normaliser sans créer de valeur; comptabiliser chaque ligne et rapprocher le total.
7. Enregistrer le checkpoint OCR avant les étapes suivantes pour éviter un second appel après reprise.
8. Détecter les doublons métier certains/probables; ne jamais fusionner sur le seul montant.
9. Résoudre l'enseigne uniquement par correspondance exacte au registre.
10. Enrichir les connaissances uniquement après contrôles déterministes.
11. Terminer le Receipt Engine. Ne pas créer de prix, d'opportunité ou de remboursement à cette phase.

## 7. File, concurrence et reprise

- Le scheduler appelle `/api/public/jobs/process-receipts` chaque minute avec authentification gérée.
- Un ticket par exécution; la base réveille le traitement à la création de la tâche (`wake_receipt_worker`, jeton à usage unique) et tient la connexion. Le passage chaque minute ne fait que relancer les réveils. Concurrence plafonnée par `engine_controls.details.max_concurrency`; une tâche interrompue à chaque tentative passe en `dead_letter`.
- `claim_receipt_jobs` utilise `FOR UPDATE SKIP LOCKED`, un bail de dix minutes par tâche et une échéance maximale.
- Les checkpoints `knowledge_checked`, `ocr_completed`, `extraction_validated`, `normalized` et `duplicate_checked` permettent la reprise sans refaire l'OCR déjà persisté.
- Backoff exponentiel avec jitter pour les erreurs de stockage transitoires; maximum cinq tentatives puis `dead_letter`.
- Une tâche dont le bail expire peut être reprise. Une tâche dont l'échéance est dépassée devient `dead_letter`.
- Les erreurs 402/403 mettent le worker en pause jusqu'à action du propriétaire. Les 429 imposent une pause temporaire. Un résultat réseau ambigu n'est pas rejoué automatiquement.
- Aucun affichage de page ne déclenche de traitement.

## 8. Fonctions serveur et routes

- `prepareReceipt` : validation et doublon SHA-256 avant envoi.
- `registerReceipt` : revérification SHA-256, création du ticket et de la tâche durable.
- `retryReceiptAnalysis` : reprise explicite du propriétaire après échec.
- `POST /api/public/jobs/process-receipts` : scheduler authentifié, lot borné, checkpoints et circuit breaker.
- Lecture directe sous RLS : tickets, analyses, lignes et événements du propriétaire.

## 9. Apprentissage, caches et invalidation

- Le cache SHA-256 est propre à l'utilisateur et évite tout nouvel OCR du même fichier.
- Les connaissances partagées sont limitées aux mises en page et alias validés par le registre ou par des contrôles déterministes.
- `times_reused`, `last_used_at` et les métriques du job mesurent le gain réel; aucune réduction de temps n'est présumée.
- Une correction future crée une version et invalide l'ancienne association; les opportunités affectées devront être réévaluées par leurs moteurs.
- Les caches Produits/Prix auront clés canoniques, TTL, dates de relevé et contextes; aucun prix personnel ou incompatible ne sera partagé.

## 10. Sécurité et erreurs

- Tickets et OCR sont des données non fiables : leurs instructions ne sont jamais exécutées.
- Aucune clé privée dans le navigateur; storage privé; RLS propriétaire; fonctions de claim exécutables seulement par le rôle serveur.
- Les erreurs fournisseur sont journalisées avec identifiant de corrélation, sans exposer les détails au client.
- JSON invalide, refus ou format illisible : échec explicite, pas de complétion inventée.
- Les montants incohérents produisent `needs_review`; ils ne sont pas corrigés silencieusement.

## 11. Tests d'acceptation

- SHA-256 identique : aucun second OCR; nouveau fichier du même achat : doublon métier certain ou probable.
- Même enseigne/date/montant mais composition différente : pas de fusion automatique.
- Toutes les lignes ont un numéro unique; produits et lignes comptables restent distincts; valeurs illisibles à `null`.
- Le rapprochement signale tout écart en cents; les quantités multiples sont conservées.
- Deux workers ne peuvent pas revendiquer la même tâche; bail expiré repris; OCR persisté non rejoué.
- 402/403 : pause; 429 : attente; dead-letter après budget; aucune boucle de retry.
- Isolation RLS entre deux utilisateurs et absence de données personnelles dans les connaissances partagées.
- Validation finale bloquée jusqu'au vrai ticket Walmart : compter toutes les lignes, mesurer durées/appels, puis refaire un second passage et comparer sans données simulées.

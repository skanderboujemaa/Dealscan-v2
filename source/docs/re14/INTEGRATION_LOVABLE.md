# DealScan — lot unique de validation RE-14

## Consigne à Lovable
Ne pas publier, ne pas modifier la base de production, ne pas déclencher de fournisseur ni acheter de crédits. Travailler uniquement sur un environnement isolé (base, stockage, compte, secrets et tâches distincts). Si cet isolement est impossible, arrêter et signaler le blocage. Ne pas exécuter les étapes suivantes sans budget de travail approuvé par le propriétaire.

1. Comparer les fichiers du correctif RE-14 au dépôt actuel; ne pas écraser des évolutions plus récentes. Utiliser les fichiers, pas les anciens diff. Examiner 0024–0026 et leurs journaux séparément. Vérifier compatibilité du schéma et permissions.
2. Désactiver tous cron et jobs et ne fournir aucune clé externe. Configurer côté serveur DEALSCAN_MONITORING_PREVIEW=1 et DEALSCAN_MONITORING_PREVIEW_USER=<UUID de test>. En base isolée uniquement, revoir et appliquer les DRAFT 0027, 0028, 0029 dans cet ordre. Ne pas les inscrire au journal de production. Régénérer les types Supabase. Compiler et exécuter Vitest; rapporter les sorties réelles et erreurs.
3. Créer un quota fictif de 100 pour le compte de test conformément à README-RE12. Utiliser un ticket synthétique déjà analysé, non dupliqué, politique encore valide, produit confirmé et contexte complet. Le worker OCR reste fermé dans ce pilote. Ne pas simuler un scan réussi.
4. Ouvrir la véritable fiche ticket dans l'aperçu : vérifier bouton violet, 100 vers 99, persistance, libellé « Autorisé (pilote) », autres lignes intactes. Tester double clic, quota 1 avec deux sessions et produits distincts, quota nul, compte étranger, produit inconnu, ticket expiré, changement de contexte, rollback en cas d'échec insertion, permissions RPC/RLS. Vérifier le registre et le compteur en base et l'absence d'appels externes dans les journaux.
5. Retourner captures, version du dépôt, sorties build/tests, résultats SQL et liste des blocages. Arrêt après validation, sans publication et sans collecte réelle.

## Limites et critères de suite
Ce lot est un pilote d'autorisation, pas un collecteur opérationnel. Pas de nouveau scan complet, paiement, recharge commerciale ni commission. Les collecteurs historiques restent bloqués. L'activation réelle exige un contrôle final de l'autorisation et une réservation atomique du budget monétaire, déduplication, expiration et traitement des appels incertains. Séparer identification et surveillance. Ne jamais modifier les remboursements historiques. Objectifs 0,005 CAD par ticket et 0,005 CAD par cycle de surveillance non démontrés.

## Vérification locale nouvelle
92 tests Node réussis sur modules compilés et contrôles statiques, 7 modules TypeScript compilés en mode strict. Voir rapport brut. Aucun test PostgreSQL, compilation complète React, appel fournisseur, ou déploiement Lovable effectué.

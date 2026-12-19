DEALSCAN RE-11 — Préparation du nouveau modèle de surveillance sélective
Base : archive originale + RE-10 cumulatif. Aucun accès à Lovable, aucun appel fournisseur, aucun déploiement.

Livraison
- src/lib/monitoring-quota.ts : forfaits indicatifs 30/100/200 à 2,99/5,99/9,99 CAD, sélection, solde, calcul de marge en microdollars.
- src/components/dealscan/monitoring-selection.tsx : composant React pilote, choix explicite, aucun produit précoché sauf réservations existantes, pas de paiement.
- scripts/monitoring-pilot/0027_monitoring_quota_DRAFT.sql : proposition de registre et RPC service-only atomique. Non inscrite au journal, non exécutée. Provisionnement manuel uniquement dans pilote, aucune attribution automatique. Refus des périodes absentes ou superposées. Vérification de propriété, ligne courante, ticket validé, identité confirmée, délai. Réservation idempotente par watch_key. Unité provisoire : ligne d'achat, pas quantité. Aucun démarrage de surveillance.
- tests/monitoring-quota.test.cjs : 11 tests Node sur module TypeScript compilé.

Constat de code : recordReceiptPrices() crée actuellement des price_watches automatiquement après identification. planDailyCollections() sélectionne les watches au statut watching (limite 5000). Le worker historique et le planificateur SQL existent également. Il faut séparer candidats et watches et protéger TOUTES les voies payantes, y compris tâches déjà en file, avant activation du nouveau modèle. Ne pas appliquer la migration pilote seule en production. Ne pas modifier les surveillances anciennes ou les remboursements existants sans plan de transition.

Prochaine intégration : RPC authentifié utilisant context.userId (jamais un userId fourni par client), lecture du quota, source/validité/durée et autorisation serveur de la collecte, réservation et activation dans une même transaction, arrêt de l'auto-activation, traitement des échecs et des reprises, blocage des tâches obsolètes au dernier point avant appel fournisseur, tests concurrents PostgreSQL et RLS. Le quota mensuel ne se recrédite pas à l'expiration d'une surveillance; prévoir durée max et plafond financier distinct. Regrouper les quantités d'un même produit lorsque identité et contexte sont confirmés; cas suppression/réimport et confidentialité à traiter. Ajouter le coût réel d'un cycle et sa provision dans admin. Facturation, recharges, expiration des crédits et commissions restent à définir/valider avant toute intégration. Pas de prédiction de baisse : classement par montant seulement.

Économie : cible 0,005 CAD par cycle, 0,005 CAD par ticket, non démontrée. Les trois offres perdent de l'argent au scénario Scavio 30 jours 0,08622 CAD/cycle sans mutualisation (autres coûts 0,30 CAD et distribution 15%). Aucun forfait public activé. Plafond de nombre d'activations ne remplace pas le plafond monétaire.

Validation : 11 tests unitaires locaux passés. Pas de PostgreSQL, pas de compilation React complète, pas de banc OCR original. Tests SQL/RLS/concurrence/flux end-to-end requis. Les anciens résultats de tests inclus sont historiques et non rejoués ici. Archive de correctifs, pas application déployable autonome.

# Validation réelle du Receipt Engine — Walmart Canada

Date : 11 décembre 2026. Document de test : ticket Walmart Canada fourni par l'utilisateur, magasin 03007, transaction 00879.

## Résultats métier communs

| Vérification | Résultat |
|---|---|
| Date normalisée | 2026-12-10, à partir de `12/10/26` et du contexte `WALMART.CA` / `QC` |
| Devise | CAD |
| Total | 213,61 $ |
| Lignes comptabilisées | 70 |
| Lignes produits | 32, dont 29 références produits et 3 détails de poids |
| Rapprochement | 21 361 cents calculés = 21 361 cents déclarés ; écart 0 |
| Lignes à vérifier | 0 |
| Autre ticket partiellement visible | Non fusionné |

## Mesures chronométrées

| Passage | OCR | Durée totale | Appel IA supplémentaire | Résultat |
|---|---:|---:|---|---|
| Premier traitement réussi, compte A | 61,606 s | 67,046 s | Oui | 70 lignes, total exact |
| Reprise du même traitement depuis le checkpoint OCR | 0 s | 3,555 s | Non | Même analyse persistée, `ocrReused: true` |
| Second envoi du fichier identique, compte A | 0 s | 1,249 s côté interface | Non | Doublon exact refusé avant stockage/OCR ; 1 ticket et 1 job conservés |
| Premier traitement, compte B | 60,427 s | 65,744 s | Oui | 70 lignes, total exact |

La reprise depuis le checkpoint réduit la durée totale mesurée de **94,7 %** par rapport au premier traitement réussi (67,046 s → 3,555 s). Le second OCR reste nécessaire pour un autre compte : les connaissances non personnelles sont réutilisées, mais le fichier et les items ne le sont jamais.

## Learning Engine

- Une connaissance `merchant_layout` Walmart est validée seulement après un rapprochement équilibré.
- Le compte B a chargé cette connaissance : `knowledgeEntriesReused: 1`.
- Le compteur persisté de la connaissance est passé à `times_reused: 1`.
- La durée OCR du compte B est comparable à celle du compte A ; aucun gain de vitesse du Learning Engine n'est revendu à partir d'un seul échantillon.

## Isolation et robustesse vérifiées

- Le compte B ne voyait aucun ticket du compte A avant son propre téléversement.
- Les deux comptes possèdent chacun leurs 70 lignes ; aucune ligne n'est mutualisée.
- Deux workers concurrents : A a reçu 2 tâches, B 0 ; aucune tâche n'a été prise deux fois.
- Le verrou global a retourné `already_running` au second worker.
- L'appel public sans secret a retourné HTTP 401 ; avec le bon secret, le traitement a réussi.
- La création automatique du profil et du rôle fonctionne après restriction des fonctions internes.
- L'interface des deux comptes affiche « Lecture terminée » et « 70 lignes comptabilisées », sans erreur console.
- 22 tests automatisés passent.

## Limites de cette validation

- Un seul ticket réel et deux comptes de test ont été utilisés ; cela ne mesure pas la robustesse sur d'autres mises en page.
- Les avertissements OCR sont conservés séparément des écarts comptables ; ils ne deviennent pas des incohérences de total.
- Les quatre appels OCR consignés incluent les essais de développement dont la validation initiale a échoué ; les reprises et le doublon exact n'ont créé aucun appel supplémentaire.
- La planification HTTP est active, mais son exécution automatique n'est pas validée : l'URL de prévisualisation protégée répond HTTP 401 à l'appel externe authentifié. Le worker local authentifié fonctionne ; la validation de la planification est reportée à la publication de l'app.

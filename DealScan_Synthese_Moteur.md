# DealScan | Revue du moteur et décision technique
**18 décembre 2026 · Candidat X1 0033 · Usage privé, hors ligne**

## Décision
Conserver X1 0032 comme base de travail et lui intégrer les corrections ciblées de BC01 et du parcours d’identification. Le moteur doit réutiliser les preuves acquises, réserver chaque appel avant de l’envoyer, conserver les raisons d’échec et mesurer séparément la reconnaissance, la preuve locale et la surveillance effective. La priorité commerciale est de démontrer qu’une source autorisée rend bien un prix comparable pour le magasin demandé.

## Le résultat sur le ticket de Brossard
Les 15 lignes transcrites de la photo donnent 95,71 $ avant taxes. Avec 3,59 $ de TPS et 7,15 $ de TVQ, le total est de 106,45 $. Le moteur regroupe les trois GNOCPSMZOV en une cible de recherche et conserve trois lignes d’achat. Il reste 13 références distinctes.

| Mesure | Résultat de la reprise |
|---|---|
| Lignes conservées | 15 sur 15, sans nouvelle lecture OCR |
| Références avec une fiche marchande concordante dans les pièces rejouées | 1 sur 13, IOGO NANO |
| Références restant à établir dans ce jeu de preuves | 12 sur 13 |
| Prix actuels prouvés pour Brossard | 0 sur 13 |
| Surveillances créées par cette exécution | 0 |

Le programme calcule les hypothèses à partir du code imprimé et compare toutes les lignes à la fiche archivée. Aucune association manuelle entre une ligne et un produit n’est fournie au moteur. Sans cette fiche, le résultat revient à zéro. Le fichier de diagnostic conservé mentionne une demande pour 1203 et une réponse pour 1061. Le compte rendu ultérieur mentionne une demande pour 3007 et la même réponse 1061. Le prix de 3,67 $ ne prouve donc aucun prix actuel à Brossard. Le rapport de reprise utilise uniquement la première pièce structurée et ne lit pas la base DEV.

Le nom de Raoul issu d’une base de codes-barres peut orienter la recherche. Il reste à établir la référence marchande exacte. Le corps de la réponse historique n’étant pas disponible, on ignore si la liste manquait ou si son type était incorrect. La tentative incertaine GNOCPSMZOV reste inchangée.

## Ce que les étapes précédentes ont apporté

| Étape revue | Acquis à conserver | Limite à traiter |
|---|---|---|
| Première application, règles et Wallet | Décisions côté serveur, séparation des montants potentiels et reçus, preuves privées, doublons et historique | L’admissibilité dépend de la politique et du canal. Une baisse n’est jamais un paiement. |
| Lecture des tickets | Extraction versionnée et reprise sans repayer une lecture. L’historique rapporte 70 lignes pour 213,61 $ | Cet autre ticket n’a pas été rejoué dans cet audit. |
| Identification et références | Hypothèses calculées, catalogue, comparaison de format, confirmation par fiche | Une référence imprimée peut admettre plusieurs codes valides. Le nom seul ne suffit pas. |
| PE et Turbo | Mutualisation par produit, variante, vendeur, zone, devise et canal. Le rapport historique simule 500 000 surveillances réparties sur 10 000 contextes | L’économie tombe à zéro lorsque chaque contexte est différent. Les droits de partage doivent être établis. |
| X1 0021 à 0032 | File persistante, reprise de tâches, plafonds, verrouillage, droits et contrôle des versions | Les 599 contrôles historiques concernent la version antérieure. Le rapport de transition indique 12 contrôles opérationnels sur 13. La fermeture OCR restait à vérifier. |
| Standalone 0003.2 | Travaux de déploiement indépendant et restauration, contrôle de 60 tables | Le journal 0003.1 disponible indique que le parcours navigateur et la validation finale n’ont pas passé. Le dossier ne suffit pas pour certifier la production. |
| BC01 et essais réels | Identifiants numériques contrôlés, distinction entre liste vide et réponse invalide, preuve de facturation par requête | Une réponse mal formée pouvait clôturer la ligne. Le comportement de localisation était déjà signalé le 12 décembre dans bluecart.server.ts. |

La revue repose sur le code exporté dd17ac2, le correctif BC01 associé à la révision déclarée ba08bea, PE361 Turbo, l’audit du 17 décembre et son inventaire de 20 rapports, la transition X1 0032, Standalone 0003.2, les diagnostics et les comptes rendus disponibles. Les résultats historiques récurrents ne sont pas additionnés. Les versions intermédiaires n’ont pas toutes été réexécutées.

## Ce qui change dans le candidat

1. Le pilote compare les hypothèses valides au catalogue et aux indices déjà disponibles. Il écarte les ambiguïtés entre plusieurs résultats de même priorité. Sans signal distinctif, il conserve l’ordre initial. Il n’ouvre aucune nouvelle autorisation pour enchaîner les hypothèses.
2. Une désignation disponible pour le code retenu peut être essayée en premier. Une première recherche par code, réglée et enregistrée avec le motif précis de liste absente ou invalide, peut passer au nom. Un incident technique n’alimente plus la mémoire partagée des recherches vides. Les noms ne confirment jamais un produit.
3. L’adaptateur conserve les décomptes, le type et les noms de champs techniques autorisés lors d’un défaut de structure. Il garde la facturation explicite de X1. Une charge indéterminée suspend le parcours.
4. La comparaison exige une clé de contrôle valide. Les codes composés uniquement de zéros, les chaînes contaminées et les magasins manquants sont refusés. Le rattachement automatique d’un achat exige désormais que sa zone corresponde au magasin confirmé. Une référence en cache sans preuve de magasin peut donc rester sans rattachement. Les anciens liens ne sont pas corrigés rétroactivement.
5. Le planificateur local, séparé du transport, compare les preuves par lot. Il filtre les prix selon le magasin, le canal, la devise, le vendeur, le produit, la variante, la disponibilité, les droits et la fraîcheur. Il peut proposer une autre source autorisée dans le budget. Les propositions doivent encore passer par les réservations transactionnelles, la vérification commerciale et le planificateur serveur.

## Résultats reproductibles

- 100 tests Node réussis, dont 67 sur les adaptateurs et 33 sur les décisions. Les fournisseurs et la réservation sont simulés. La syntaxe des neuf fichiers TypeScript ajoutés ou modifiés a été contrôlée.
- Avec des fiches et prix fictifs, les 13 références arrivent à l’étape de vérification, sans créer de surveillance. Ce contrôle démontre le chemin logique.
- 10 000 lignes distinctes, 10 000 fiches et 10 000 prix simulés déjà en mémoire ont été traités en 219 ms lors d’une exécution Node 24.24.0. Avec 10 000 lignes identiques, une seule proposition de relevé a été produite. Ce test exclut OCR, réseau, base, concurrence et notifications. Il ne mesure pas le débit de tickets réels.
- Aucun appel fournisseur et aucune dépense engagée. Aucune migration, publication ou écriture sur Remix DEV, Original ou le Wallet.

## Ce qui empêche la surveillance réelle

Le pilote d’identification reste raccordé à BlueCart. La sélection entre sources locales fonctionne en simulation. Aucun fournisseur n’a encore démontré ici un prix utilisable pour le magasin 3007 dans le bon canal. Le pilote conserve sa sélection de 200 lignes récentes et ses autorisations historiques. Les anciennes lignes closes demandent une reprise contrôlée. Les variantes non alimentaires sans format prouvé peuvent encore rester bloquées. Le transport commercial protégé reste fermé.

L’export actuel de Remix DEV et le schéma effectif manquent pour comparer et intégrer les modifications. La compilation complète, Vitest, PostgreSQL, le raccordement du planificateur local, la reprise d’un enregistrement de catalogue interrompu et le cycle de surveillance réel restent à valider. Le script SQL de test est fourni pour une base jetable. Ce lot ne doit pas remplacer directement le projet actif.

## Critère de réussite

Pour ce ticket, produire un état vérifiable pour chacune des 13 références, avec quantité et lignes d’origine. Afficher une surveillance effective uniquement avec une tâche autorisée, une preuve de prix du bon contexte et un prochain passage financé. Vérifier ensuite la deuxième exécution et la déduplication des alertes. Conserver les absences de source et les refus par motif. Vérifier le calcul d’une baisse et l’admissibilité séparément, sans inscription fictive au Wallet.

La prochaine validation utile concerne une source qui sait servir le magasin choisi. Réutiliser pour cela une identité déjà établie. Exiger la preuve du magasin réellement retourné avant toute campagne sur l’ensemble du ticket. Si aucune source n’y répond, rendre cette absence visible et conserver les lignes en attente.

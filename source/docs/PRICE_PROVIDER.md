# Fournisseur de prix V1 — Best Buy Canada via Apify

État au 19 déc. 2026 : **construit et testé avec des réponses simulées uniquement. Rien n'est activé, aucun appel réel,
aucune dépense.** L'activation demande l'accord écrit du propriétaire.

## Décisions du propriétaire (audit du 19 déc. 2026)

- **D** — Promesse : « on repère une baisse possible, vous confirmez en magasin ». Aucun texte ne promet de récupérer de l'argent.
- **A** — Enseigne de départ : Best Buy Canada (CA V4 `DPL-CA-BESTBUY`, `confirmed_scope`).
- **B** — Source de prix **automatique** (remplace « le client vérifie lui-même »).
- **C** — OCR Anthropic, modèle intermédiaire (Sonnet) par défaut, plafond quotidien par utilisateur, Opus exclu.
- **E** — Geler ce que liste la section 4 de l'audit ; ne rien supprimer sans accord écrit.

## Recherche (sans rien exécuter)

apify.com et bestbuy.ca ne sont pas joignables depuis l'environnement de développement : les informations ci-dessous
viennent des résumés de recherche web, **pas** des pages lues directement. Dates de maintenance, nombre d'utilisateurs
et incidents : **non vérifiés**.

| Candidat | Prix annoncé | Entrée | Sortie annoncée | Risques |
| --- | --- | --- | --- | --- |
| [yugenox/bestbuy-canada-scraper](https://apify.com/yugenox/bestbuy-canada-scraper) (**par défaut**) | dès 1,50 $ US / 1 000 résultats | liste de SKU ou URL bestbuy.ca | prix, UPC, stock par magasin (code postal), offres Marketplace, vendeur ; SKU inconnu = ligne d'erreur | prix régulier non confirmé ; `ehfByProvince` = écofrais, **pas** un prix provincial |
| [loudtzu/bestbuy-ca-product-search](https://apify.com/loudtzu/bestbuy-ca-product-search) | dès 0,51 $ US / 1 000 | SKU | prix CAD par province, prix régulier, économie, fin de solde, vendeur Marketplace, stock en ligne | le moins cher ; « par province » à vérifier ; éditeur moins connu |
| [zaiqltd/best-buy-canada-scraper](https://apify.com/zaiqltd/best-buy-canada-scraper) | ≈ 1 $ US / 1 000 | SKU non confirmé (peut-être mots-clés) | prix, prix régulier, économie, vendeur, unités en ligne, stock de 30 magasins | format d'entrée incertain |

Vus aussi, non retenus : trovevault (mots-clés), b2b_lead_generation (2,99 $ / 1 000), mlg14.

Risques communs :

- **Rupture** : un scraper casse quand bestbuy.ca change sa page. Le code rejette toute réponse douteuse (jamais de supposition).
- **Qualité** : prix en ligne ≠ prix en magasin ; la province n'est pas garantie ; le vendeur peut être Marketplace.
- **Conditions d'utilisation de Best Buy Canada** (section 7, « No Linking, Framing, Mirroring, Scraping, Data-Mining
  or Postings ») : « The framing, mirroring, scraping or data-mining of the Website or any of its content in any form
  and by any means is strictly prohibited. » ([source](https://www.bestbuy.ca/en-ca/help/policies-and-terms-and-conditions/conditions-of-use),
  citée d'après la recherche, page non lue directement ; version française non trouvée). Passer par Apify ne retire pas
  ce risque. **Recommandation : avis juridique avant tout essai réel, ou partenariat / flux autorisé.** L'API développeur
  de Best Buy semble limitée aux États-Unis (non vérifié).

## Ce qui est construit

- `src/lib/v1/price-provider.ts` : interface `PriceProvider` (interchangeable), relevé « prix en ligne relevé »
  (`online_price_observed`, date, source), règles pures. `assessOnlineReading` ne renvoie **jamais** « admissible » :
  au mieux « à confirmer », avec la raison `online_price_to_confirm_in_store`. Vendeur Marketplace → relevé inutilisable.
- `src/lib/v1/apify-bestbuy.ts` : adaptateur Apify en HTTP direct. Fermé si `DEALSCAN_PRICE_PROVIDER_ENABLED` ≠ `true`,
  si `APIFY_TOKEN` est vide ou si l'acteur n'est pas dans la liste autorisée. Jeton dans l'en-tête seulement. Un seul
  passage pour tous les produits, avec `maxItems` et `maxTotalChargeUsd`. SKU exact uniquement (jamais par le nom),
  URL bestbuy.ca uniquement, CAD uniquement, prix régulier < prix → rejet.
- `src/lib/v1/price-reading.server.ts` : relevé quotidien. Réserve en base **avant** l'appel payant, règle ensuite.
  Ne remplace jamais une réclamation en cours, un remboursement reçu ou un refus.
- `src/lib/v1/price-reading-store.server.ts` : stockage Supabase (service role).
- `db/v1` 0003 : budget, réservations, relevés (voir `docs/V1_SCHEMA.md`).

## Plafonds durs

| Plafond | Code | Base |
| --- | --- | --- |
| 10 $ au total pour l'essai | `PRICE_TEST_BUDGET_CENTS = 1000` | `cap_cents` ≤ 1000 (CHECK) ; arrêt automatique (`enabled = false`) |
| 20 produits surveillés | `PRICE_TEST_MAX_PRODUCTS = 20` | `max_products` ≤ 20 (CHECK) |
| 1 relevé par produit et par jour | `planSkus` | `UNIQUE (provider, sku, day)` |
| Estimation prudente | 5 ¢ + 1 ¢ par produit (≥ 6 × le tarif annoncé) | débit = max(estimation, coût annoncé) |

Les estimations ouvertes comptent dans le budget. Le plafond Apify du compte (à créer par le propriétaire) est une
troisième barrière.

## À vérifier au premier essai (non vérifié)

- nom du champ d'entrée pour la liste de SKU (`ACTORS[...].buildInput`, aujourd'hui `{ skus: [...] }`) ;
- noms des champs de sortie (`salePrice`, `regularPrice`, `sellerName`, `isAvailable`…) ;
- prise en compte de `maxItems` et `maxTotalChargeUsd` par l'acteur.

## Activation (seulement après accord écrit)

1. Avis juridique sur la section 7 des conditions de Best Buy Canada.
2. Compte Apify créé par le propriétaire, avec un plafond d'usage mensuel.
3. Vérifier les onglets Input/Output de l'acteur choisi et ajuster `ACTORS`.
4. `.env.local` : `APIFY_TOKEN`, `DEALSCAN_APIFY_ACTOR`, `DEALSCAN_PRICE_PROVIDER_ENABLED=true`.
5. Base jetable : `UPDATE price_provider_budget SET enabled = true WHERE provider = 'apify_bestbuy_ca'`.
6. Un seul passage sur 1 à 3 SKU, puis relire le relevé et la dépense.

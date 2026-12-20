// Fournisseur de prix SIMULÉ (V1, base locale jetable uniquement). Aucun réseau, aucune dépense réelle.
// Il respecte le même contrat que les vrais fournisseurs : réservation, un relevé par produit et par jour, plafond.
import { isSku, type PriceProvider, type ProviderRun } from "./price-provider";

/** Clé du fournisseur simulé : sa ligne de budget n'existe que dans les données de départ LOCALES. */
export const SIMULATED_PRICE_PROVIDER = "simulated_local";
/** Coût fictif compté dans le plafond local (1 ¢ par produit) ; rien n'est facturé. */
export const SIMULATED_ESTIMATE_CENTS = 1;
/** Bornes du prix saisi pour la simulation (0,01 $ à 100 000 $). */
export const SIMULATED_PRICE_MIN_CENTS = 1;
export const SIMULATED_PRICE_MAX_CENTS = 10_000_000;
/** Décalage de jour autorisé pour rejouer la simulation (un relevé par produit et par jour). */
export const SIMULATED_MAX_DAY_OFFSET = 90;

export const isSimulatedPrice = (v: unknown): v is number =>
  typeof v === "number" &&
  Number.isInteger(v) &&
  v >= SIMULATED_PRICE_MIN_CENTS &&
  v <= SIMULATED_PRICE_MAX_CENTS;

/** Prix fixés à l'avance par SKU. Vendu par l'enseigne et disponible : seul le prix varie. */
export function simulatedPriceProvider(
  prices: Readonly<Record<string, number>>,
  observedAt: Date,
): PriceProvider {
  return {
    key: SIMULATED_PRICE_PROVIDER,
    merchantDomain: "bestbuy.ca",
    estimateCents: (n) => Math.max(1, n) * SIMULATED_ESTIMATE_CENTS,
    async read(skus): Promise<ProviderRun> {
      const run: ProviderRun = { readings: [], rejected: [], reportedCostCents: 0, runId: null };
      for (const sku of skus) {
        const price = prices[sku];
        if (!isSku(sku) || !isSimulatedPrice(price)) {
          run.rejected.push({ sku: isSku(sku) ? sku : null, reason: "no_simulated_price" });
          continue;
        }
        run.readings.push({
          kind: "online_price_observed",
          sku,
          priceCents: price,
          regularPriceCents: null,
          currency: "CAD",
          province: null,
          soldByMerchant: true,
          available: true,
          observedAt: observedAt.toISOString(),
          source: {
            provider: SIMULATED_PRICE_PROVIDER,
            actor: "local-fixture",
            runId: null,
            url: null,
          },
        });
      }
      return run;
    },
  };
}

// Fournisseur de prix interchangeable (V1). Règles pures : aucun réseau, aucune base.
// Un relevé = « prix en ligne relevé » (jamais un prix en magasin, jamais « vérifié »). Un doute = « à confirmer ».
import { assessEligibility, type Purchase } from "../price-verify";
import type { PolicyData } from "../policy-schema";

/** Plafonds DURS du premier essai (décision du propriétaire, 19 déc. 2026). La base applique les mêmes bornes. */
export const PRICE_TEST_BUDGET_CENTS = 1000;
export const PRICE_TEST_MAX_PRODUCTS = 20;
/** Un seul relevé par produit et par jour. */
export const READINGS_PER_PRODUCT_PER_DAY = 1;

export type OnlinePriceReading = {
  kind: "online_price_observed";
  sku: string;
  priceCents: number;
  regularPriceCents: number | null;
  currency: "CAD";
  province: string | null;
  soldByMerchant: boolean | null;
  available: boolean | null;
  observedAt: string;
  source: { provider: string; actor: string; runId: string | null; url: string | null };
};
export type RejectedItem = { sku: string | null; reason: string };
export type ProviderRun = {
  readings: OnlinePriceReading[];
  rejected: RejectedItem[];
  reportedCostCents: number | null;
  runId: string | null;
};

/** Contrat commun à tous les fournisseurs. Changer de fournisseur = écrire un autre adaptateur, rien d'autre. */
export interface PriceProvider {
  readonly key: string;
  readonly merchantDomain: string;
  /** Estimation prudente (toujours au-dessus du tarif annoncé) pour un passage portant sur n produits. */
  estimateCents(skuCount: number): number;
  /** Un seul passage pour tous les produits ; maxChargeCents = plafond transmis au fournisseur. */
  read(skus: readonly string[], maxChargeCents: number): Promise<ProviderRun>;
}

export class PriceProviderError extends Error {
  constructor(
    readonly kind:
      | "disabled"
      | "missing_token"
      | "rejected"
      | "payment"
      | "rate_limit"
      | "server"
      | "network"
      | "timeout"
      | "invalid_response",
    message: string,
  ) {
    super(message);
    this.name = "PriceProviderError";
  }
}

export const isSku = (v: unknown): v is string => typeof v === "string" && /^[0-9]{1,20}$/.test(v);

/** Dollars (nombre ou texte « 1 299,99 $ » / « $1,299.99 ») → cents. Toute forme douteuse → null. */
export function moneyToCents(v: unknown): number | null {
  if (typeof v === "number")
    return Number.isFinite(v) && v > 0 && v < 1_000_000 ? Math.round(v * 100) : null;
  if (typeof v !== "string") return null;
  const t = v.replace(/\s|\u00a0|\$|CAD/gi, "");
  let n: string;
  if (/^\d{1,3}(,\d{3})*(\.\d{1,2})?$/.test(t) || /^\d+(\.\d{1,2})?$/.test(t))
    n = t.replace(/,/g, "");
  else if (/^\d{1,3}(\.\d{3})*(,\d{1,2})?$/.test(t) || /^\d+(,\d{1,2})?$/.test(t))
    n = t.replace(/\./g, "").replace(",", ".");
  else return null;
  return moneyToCents(Number(n));
}

/** Jour du relevé (fuseau de Toronto), pour la règle « un relevé par produit et par jour ». */
export const torontoDay = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);

/** Prépare la liste des produits à relever : SKU valides, uniques, au plus PRICE_TEST_MAX_PRODUCTS. */
export function planSkus(candidates: readonly string[], max = PRICE_TEST_MAX_PRODUCTS) {
  const unique = [...new Set(candidates.filter(isSku))];
  return { skus: unique.slice(0, max), skippedOverLimit: unique.slice(max) };
}

export type WatchForAssessment = {
  purchaseDate: string;
  paidUnitCents: number;
  quantity: number | null;
  channel: "store" | "online";
  priorRefundsCents: number | null;
};

/** Admissibilité à partir d'un prix en ligne relevé : toujours prudente.
 * - vendeur autre que l'enseigne (Marketplace) → relevé inutilisable ;
 * - vendeur inconnu, prix en ligne non vérifié en magasin → jamais « admissible », au mieux « à confirmer ». */
export function assessOnlineReading(
  policy: PolicyData | null,
  watch: WatchForAssessment,
  reading: OnlinePriceReading,
  observedOn: string,
) {
  if (reading.soldByMerchant === false)
    return { status: "not_usable" as const, reasons: ["marketplace_seller"], potentialCents: 0 };
  const purchase: Purchase = {
    purchase_date: watch.purchaseDate,
    paid_unit_price: watch.paidUnitCents / 100,
    quantity: watch.quantity,
    channel: watch.channel,
    prior_refunds: watch.priorRefundsCents == null ? null : watch.priorRefundsCents / 100,
    excluded: null,
    same_merchant: true,
  };
  const r = assessEligibility(policy, purchase, reading.priceCents / 100, observedOn);
  const reasons = [...r.reasons];
  if (reading.soldByMerchant == null) reasons.push("seller_unconfirmed");
  if (reading.available !== true) reasons.push("availability_unconfirmed");
  reasons.push("online_price_to_confirm_in_store");
  // Montant indicatif : (payé − relevé) × quantité (1 si inconnue, signalé par quantity_unknown), moins les
  // remboursements antérieurs connus. Jamais « reçu », jamais garanti : à confirmer en magasin.
  const diff =
    Math.max(0, watch.paidUnitCents - reading.priceCents) * (watch.quantity ?? 1) -
    (watch.priorRefundsCents ?? 0);
  const potentialCents = r.amount > 0 ? Math.round(r.amount * 100) : Math.max(0, diff);
  if (r.status === "eligible" || r.status === "to_confirm")
    return { status: "to_confirm" as const, reasons: [...new Set(reasons)], potentialCents };
  return { status: r.status, reasons: [...new Set(reasons)], potentialCents: 0 };
}

// Price Verify + Eligibility Engine : règles pures (aucune I/O). Un champ inconnu n'est jamais supposé.
import type { PolicyData } from "./policy-schema";
import { applySpecialRules, type PurchaseFacts } from "./special-rules";
const cents = (n: number) => Math.round(n * 100);

export const VERIFY_MAX_AGE_HOURS = 24;
export const VERIFY_RIGHTS = ["internal_use_and_mutualization"] as const;

export type Evidence = {
  gtin: string | null; variant_key: string | null; seller: string | null; zone_key: string | null; channel: string | null;
  unit_price: number | null; currency: string | null; fetched_at: string | null; available: boolean | null; usage_rights: string | null;
  kind: string;
};
export type Ctx = { gtin: string; variant_key: string; seller: string; zone_key: string; channel: string; currency: string; is_complete: boolean };
export const CHECKS = ["identity", "variant", "seller", "zone", "channel", "price", "currency", "freshness", "availability", "rights"] as const;

/** Dix contrôles ; un prix de ticket (kind=paid) n'est jamais vérifiable. */
export function verifyPrice(e: Evidence, c: Ctx, now: Date) {
  const age = e.fetched_at ? (now.getTime() - new Date(e.fetched_at).getTime()) / 3.6e6 : null;
  const checks: Record<(typeof CHECKS)[number], boolean> = {
    identity: !!e.gtin && e.gtin === c.gtin,
    variant: !!e.variant_key && e.variant_key === c.variant_key,
    seller: !!e.seller && e.seller === c.seller,
    zone: c.is_complete && !!e.zone_key && e.zone_key === c.zone_key,
    channel: !!e.channel && e.channel === c.channel,
    price: e.unit_price != null && Number.isFinite(e.unit_price) && e.unit_price > 0,
    currency: !!e.currency && e.currency === c.currency,
    freshness: age != null && age >= 0 && age <= VERIFY_MAX_AGE_HOURS,
    availability: e.available === true,
    rights: !!e.usage_rights && (VERIFY_RIGHTS as readonly string[]).includes(e.usage_rights),
  };
  const passed = e.kind !== "paid" && CHECKS.every((k) => checks[k]);
  return { passed, checks };
}

export type Purchase = { purchase_date: string; paid_unit_price: number; quantity: number | null; channel: string; prior_refunds: number | null; excluded: boolean | null; same_merchant: boolean;
  /** Faits utiles aux règles spéciales CA V4 ; absents = inconnus. */
  facts?: PurchaseFacts };
export type EligibilityStatus = "eligible" | "to_confirm" | "not_eligible" | "policy_unknown";

/** (payé − vérifié) × quantité − remboursements antérieurs, minimum 0, au cent près. */
export function potentialRefund(paid: number, verified: number, qty: number, prior: number) {
  return Math.max(0, (cents(paid) - cents(verified)) * qty - cents(prior)) / 100;
}

export const normalizeChannel = (c: string) => (c === "in_store" ? "store" : c);

export function assessEligibility(policy: PolicyData | null, p: Purchase, verifiedUnitPrice: number, verifiedOn: string) {
  const reasons: string[] = [];
  if (!policy || policy.post_purchase == null || policy.days == null || policy.start !== "purchase" || !policy.channels?.length)
    return { status: "policy_unknown" as EligibilityStatus, reasons: ["policy_missing_or_ambiguous"], amount: 0 };
  if (policy.post_purchase === false) return { status: "not_eligible" as EligibilityStatus, reasons: ["no_post_purchase_adjustment"], amount: 0 };
  // Délais (base, membres, électronique, achat soldé, garantie concurrentielle séparée), ajustements, régions, statut.
  const special = applySpecialRules(policy, p.facts ?? {}, p.same_merchant, p.purchase_date, verifiedOn);
  reasons.push(...special.blockers);
  // « in_store » (contextes de prix) et « store » (bibliothèque des politiques) désignent le même canal.
  if (!policy.channels.map(normalizeChannel).includes(normalizeChannel(p.channel))) reasons.push("channel_not_covered");
  if (p.excluded === true) reasons.push("excluded_product");
  if (p.same_merchant ? policy.own_price !== true : policy.competitor_price !== true) reasons.push(p.same_merchant ? "own_price_not_covered" : "competitor_price_not_covered");
  if (cents(verifiedUnitPrice) >= cents(p.paid_unit_price)) reasons.push("no_lower_price");
  if (p.quantity == null || p.quantity <= 0) reasons.push("quantity_unknown");
  if (p.prior_refunds == null) reasons.push("prior_refunds_unknown");
  const pendingOnly = ["quantity_unknown", "prior_refunds_unknown"];
  if (reasons.some((r) => !pendingOnly.includes(r))) return { status: "not_eligible" as EligibilityStatus, reasons, amount: 0 };
  if (reasons.length) return { status: "to_confirm" as EligibilityStatus, reasons: [...reasons, ...special.pending], amount: 0 };
  const amount = potentialRefund(p.paid_unit_price, verifiedUnitPrice, p.quantity!, p.prior_refunds!);
  if (amount === 0) return { status: "not_eligible" as EligibilityStatus, reasons: ["already_refunded"], amount };
  const pending: string[] = [...special.pending];
  if (p.excluded == null && policy.exclusions?.length) pending.push("exclusions_unconfirmed");
  if (policy.conditions?.length) pending.push("conditions_to_present");
  if (policy.automatic_eligibility_enabled !== true) pending.push("automatic_eligibility_disabled");
  // « admissible » seulement si la fiche est confirmed_scope et qu'aucune règle ne reste à confirmer (special.pending).
  // Le montant reste « potentiel » ; il n'entre jamais dans le Wallet ici.
  return { status: (pending.length ? "to_confirm" : "eligible") as EligibilityStatus, reasons: pending, amount };
}

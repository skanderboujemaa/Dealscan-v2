// Merchant Matching Engine : règles pures (aucune I/O), communes à toutes les enseignes et à tous les fournisseurs.
// Une variante n'est jamais inventée ; un champ de politique inconnu n'est jamais supposé.
import type { PolicyData } from "./policy-schema";
import { normalizeChannel } from "./price-verify";
import { packaging } from "./search-provider";

const keyOf = (text: string | null | undefined) => {
  const p = packaging(text);
  return p.amount && p.unit ? `${p.pack && p.pack > 1 ? `${p.pack}x` : ""}${p.amount}${p.unit}` : null;
};

/** Variante établie par les preuves d'identification : format du catalogue, sinon format porté par la fiche marchande.
 * Deux preuves contradictoires, ou aucune, laissent la variante non prouvée (null). */
export function variantFromEvidence(e: { quantityLabel?: string | null; merchantTitle?: string | null }): { key: string; source: "catalogue" | "merchant_record" } | null {
  const catalogue = keyOf(e.quantityLabel);
  const record = keyOf(e.merchantTitle);
  if (catalogue && record && catalogue !== record) return null;
  if (catalogue) return { key: catalogue, source: "catalogue" };
  return record ? { key: record, source: "merchant_record" } : null;
}

export type ObservationDecision = "same_channel" | "allowed" | "not_allowed" | "unknown";
/** Un prix observé sur un autre canal que l'achat n'ouvre droit à rien sans une politique qui le dit expressément (price_channels). */
export function observationDecision(policy: Pick<PolicyData, "price_channels"> | null, purchaseChannel: string, observationChannel: string): ObservationDecision {
  if (normalizeChannel(purchaseChannel) === normalizeChannel(observationChannel)) return "same_channel";
  const accepted = policy?.price_channels;
  if (!accepted?.length) return "unknown";
  return accepted.map(normalizeChannel).includes(normalizeChannel(observationChannel)) ? "allowed" : "not_allowed";
}

/** Zone d'un prix du site de l'enseigne dont le magasin n'est pas confirmé : prix en ligne, jamais prix d'un magasin. */
export const ONLINE_ZONE = "online";
export type PriceScope = "store_localized" | "online_unlocalized";
export type LinkFacts = { identityConfirmed: boolean; matchVerified: boolean; variantKey: string | null; zoneKey: string; decision: ObservationDecision; scope?: PriceScope };
/** Motifs qui empêchent de rattacher une surveillance à un contexte d'observation ; vide = toutes les conditions sont réunies. */
/** La surveillance d'un prix est indépendante de l'admissibilité au remboursement : la décision de politique est conservée sur le lien, elle ne bloque jamais. */
export function linkBlockers(f: LinkFacts): string[] {
  const reasons: string[] = [];
  if (!f.identityConfirmed) reasons.push("identity_unconfirmed");
  if (!f.matchVerified) reasons.push("merchant_match_missing");
  if (!f.variantKey) reasons.push("variant_unproven");
  // Portée en ligne : le magasin n'entre pas dans le contexte observé, il n'a donc pas à être connu.
  if (f.scope !== "online_unlocalized" && !/^store:\d+$/.test(f.zoneKey)) reasons.push("store_unknown");
  return reasons;
}

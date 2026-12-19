import { describe, expect, it } from "vitest";
import { linkBlockers, observationDecision, variantFromEvidence } from "@/lib/merchant-matching";

describe("correspondance marchande : variante tirée des preuves", () => {
  it("prend le format du catalogue", () => expect(variantFromEvidence({ quantityLabel: "6 x 93 ml" })).toEqual({ key: "6x93ml", source: "catalogue" }));
  it("prend le format de la fiche marchande quand le catalogue n'en porte pas", () =>
    expect(variantFromEvidence({ quantityLabel: null, merchantTitle: "Kéfir nature 1 L" })).toEqual({ key: "1000ml", source: "merchant_record" }));
  it("n'invente rien sans preuve", () => expect(variantFromEvidence({ quantityLabel: null, merchantTitle: "Baguette parisienne" })).toBeNull());
  it("refuse deux preuves contradictoires", () => expect(variantFromEvidence({ quantityLabel: "500 g", merchantTitle: "Yogourt 650 g" })).toBeNull());
});

describe("correspondance marchande : canal d'achat et canal d'observation", () => {
  it("même canal : rien à décider", () => expect(observationDecision(null, "online", "online")).toBe("same_channel"));
  it("magasin et in_store désignent le même canal", () => expect(observationDecision(null, "in_store", "store")).toBe("same_channel"));
  it("politique muette : inconnu, jamais supposé", () => expect(observationDecision({ price_channels: null }, "in_store", "online")).toBe("unknown"));
  it("politique qui accepte le prix en ligne", () => expect(observationDecision({ price_channels: ["store", "online"] }, "in_store", "online")).toBe("allowed"));
  it("politique qui ne l'accepte pas", () => expect(observationDecision({ price_channels: ["store"] }, "in_store", "online")).toBe("not_allowed"));
});

describe("correspondance marchande : rattachement à la surveillance", () => {
  const ok = { identityConfirmed: true, matchVerified: true, variantKey: "6x93ml", zoneKey: "store:01203", decision: "allowed" as const };
  it("rattache quand toutes les conditions sont réunies", () => expect(linkBlockers(ok)).toEqual([]));
  it("bloque sans référence marchande vérifiée", () => expect(linkBlockers({ ...ok, matchVerified: false })).toEqual(["merchant_match_missing"]));
  it("bloque sans variante prouvée", () => expect(linkBlockers({ ...ok, variantKey: null })).toEqual(["variant_unproven"]));
  it("une admissibilité incertaine n'empêche pas la surveillance", () => expect(linkBlockers({ ...ok, decision: "unknown" })).toEqual([]));
  it("une admissibilité refusée n'empêche pas la surveillance", () => expect(linkBlockers({ ...ok, decision: "not_allowed" })).toEqual([]));
  it("bloque sans numéro de magasin", () => expect(linkBlockers({ ...ok, zoneKey: "unknown" })).toEqual(["store_unknown"]));
});

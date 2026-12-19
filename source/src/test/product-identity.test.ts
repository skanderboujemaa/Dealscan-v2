import { describe, expect, it } from "vitest";
import { classifyReceiptCode, decideStatus, isNegativeExpired, quantityEvidence, gtinCheckDigit, isValidGtin, priceContextKey, textEvidence } from "@/lib/product-identity";

describe("Product Identity Engine", () => {
  it("reconstruit l'UPC Walmart sans présumer que le code imprimé est un UPC", () => {
    const r = classifyReceiptCode("062020000840");
    expect(r.kind).toBe("receipt_code_12");
    expect(r.gtinCandidates[0]).toBe("0062020000842");
    expect(isValidGtin("062020000840")).toBe(false);
    expect(gtinCheckDigit("301762042503")).toBe(5);
  });
  it("classe les codes à poids variable sans recherche", () => {
    expect(classifyReceiptCode("222877000000")).toEqual({ kind: "variable_weight", gtinCandidates: [], aliasKey: "VW:222877" });
    expect(classifyReceiptCode("222877001018").aliasKey).toBe("VW:222877");
    expect(classifyReceiptCode("ABC").kind).toBe("unrecognized");
  });
  it("un code trouvé sans désignation concordante reste candidat", () => {
    expect(textEvidence("OVSKGNPSMZ", ["Mozzarella", "Saputo"]).corroborated).toBe(false);
    expect(decideStatus(true, [])).toBe("candidate");
    expect(textEvidence("NUTELLA 725G", ["Hazelnut spread", "Ferrero, Nutella"]).corroborated).toBe(true);
    expect(decideStatus(true, ["NUTELLA"], true)).toBe("confirmed");
    expect(decideStatus(false, ["NUTELLA"])).toBe("not_identified");
  });
  it("un seul mot abrégé ou un format contradictoire ne confirme pas", () => {
    expect(decideStatus(true, ["NAT"], null)).toBe("candidate");
    expect(decideStatus(true, ["EDAM"], null)).toBe("candidate");
    expect(decideStatus(true, ["BUENO"], true)).toBe("confirmed");
    expect(quantityEvidence("NAT 3.25 2L", "1 l")).toBe(false);
    expect(quantityEvidence("NUTELLA 725G", "725 g")).toBe(true);
    expect(quantityEvidence("COCA-COLA", "710 ml")).toBeNull();
    expect(decideStatus(true, ["COCA", "COLA"], false)).toBe("candidate");
    expect(quantityEvidence("NAT 3.25 2L", "")).toBeNull();
    expect(decideStatus(true, ["TOM", "MOZ"], null)).toBe("candidate");
    expect(decideStatus(true, ["FROM", "SUISSE"], null)).toBe("confirmed");
  });
  it("un mot répété ne crée pas une seconde preuve", () => {
    expect(textEvidence("EDAM EDAM", ["Edam fromage"]).matched).toEqual(["EDAM"]);
    expect(decideStatus(true, ["EDAM", "EDAM"])).toBe("candidate");
    expect(decideStatus(true, ["EDAM", "FROM"])).toBe("confirmed");
  });
  it("une recherche négative expire après 30 jours", () => {
    const now = Date.parse("2026-12-11T00:00:00Z");
    expect(isNegativeExpired("2026-12-01T00:00:00Z", now)).toBe(false);
    expect(isNegativeExpired("2026-11-01T00:00:00Z", now)).toBe(true);
  });
  it("mutualise un contexte identique et sépare deux zones", () => {
    const base = { merchantId: "m", productId: "p", country: "ca", currency: "cad" };
    expect(priceContextKey(base).key).toBe(priceContextKey({ ...base, country: "CA", currency: "CAD" }).key);
    expect(priceContextKey({ ...base, zoneKey: "QC-1" }).key).not.toBe(priceContextKey({ ...base, zoneKey: "ON-1061" }).key);
    expect(priceContextKey(base).isComplete).toBe(false);
  });
});

import { shouldReexamineAlias } from "@/lib/product-identity";
describe("réexamen d'une correspondance non confirmée", () => {
  const base = { status: "not_identified", kind: "receipt_code_12", expired: false, lookupsRecorded: 0, lookupsAllowed: true };
  it("réexamine un code jamais consulté dès que la consultation est permise", () => expect(shouldReexamineAlias(base)).toBe(true));
  it("ne réexamine pas un code déjà consulté et non expiré", () => expect(shouldReexamineAlias({ ...base, lookupsRecorded: 2 })).toBe(false));
  it("ne réexamine pas sans consultation permise", () => expect(shouldReexamineAlias({ ...base, lookupsAllowed: false })).toBe(false));
  it("ne réexamine jamais une correspondance confirmée ni un poids variable", () => {
    expect(shouldReexamineAlias({ ...base, status: "confirmed", expired: true })).toBe(false);
    expect(shouldReexamineAlias({ ...base, kind: "variable_weight", expired: true })).toBe(false);
  });
});

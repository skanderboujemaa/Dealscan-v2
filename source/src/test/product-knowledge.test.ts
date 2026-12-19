import { describe, expect, it } from "vitest";
import { classifyReceiptCode, decideStatus, gtinCheckDigit } from "@/lib/product-identity";
import { IDENTITY_ORDER, codeProfile, expandDescription, learnAbbreviations, mergeMeaning, merchantReferenceKey, packagingScanEvidence, separateEvidence, transformForHypothesis, universalIdentityKey } from "@/lib/product-knowledge";

describe("Knowledge Engine — identification universelle (données isolées)", () => {
  it("cherche le GTIN indépendamment de l'enseigne, après bibliothèque et alias", () => {
    expect(IDENTITY_ORDER.indexOf("gtin_any_merchant")).toBeGreaterThan(IDENTITY_ORDER.indexOf("merchant_alias"));
    expect(IDENTITY_ORDER[0]).toBe("dealscan_library");
  });
  it("une abréviation garde plusieurs significations avec contexte, provenance et confiance", () => {
    const l = learnAbbreviations("TCHE EDAM", ["Edam fromage en tranches"], "fromage", "alias:test");
    expect(l.find((x) => x.abbr === "TCHE")).toBeUndefined(); // TCHE ne débute aucun mot : non appris
    let e = mergeMeaning(null, "POIT", "m", { meaning: "POITRINE", context: "viande", provenance: "a" });
    e = mergeMeaning(e, "POIT", "m", { meaning: "POITRINE", context: "viande", provenance: "b" });
    e = mergeMeaning(e, "POIT", "m", { meaning: "POIVRON", context: "legume", provenance: "c" });
    expect(e.meanings.map((m) => m.meaning)).toEqual(["POITRINE", "POIVRON"]);
    expect(e.meanings[0]!.confidence).toBeLessThan(1);
  });
  it("l'expansion d'abréviations n'est jamais probante", () => {
    const dict = new Map([["GN", { abbr: "GN", merchantId: "m", meanings: [{ meaning: "GNOCCHI", context: "pates", provenance: "x", confidence: 0.9, occurrences: 9 }] }]]);
    expect(expandDescription("OV SK GN PS MZ", dict).probative).toBe(false);
    expect(decideStatus(true, [], null)).toBe("candidate"); // OVSKGNPSMZ : aucun mot corroborant ⇒ candidat
  });
  it("OVSKGNPSMZ reste candidat malgré un code exact", () => {
    const c = classifyReceiptCode("058441900810");
    expect(c.gtinCandidates[0]).toBe("0058441900816");
    expect(decideStatus(true, ["OVSKGNPSMZ".slice(0, 0)].filter(Boolean), null)).toBe("candidate");
  });
  it("une transformation observée sur un ticket n'est pas une règle d'enseigne", () => {
    expect(transformForHypothesis(0)).toBe("upc_check_digit_replaced");
    expect(codeProfile({ upc_check_digit_replaced: 1 })).toMatchObject({ status: "observed", universal: false });
    expect(codeProfile({ upc_check_digit_replaced: 19, ean13_without_check: 1 }).status).toBe("habitual");
    expect(codeProfile({ upc_check_digit_replaced: 6, ean13_without_check: 6 }).status).toBe("observed");
  });
  it("le scan volontaire d'un emballage confirme l'association seulement s'il correspond", () => {
    const c = classifyReceiptCode("064420010020").gtinCandidates;
    expect(packagingScanEvidence("064420010025", c).associatesReceiptCode).toBe(true);
    expect(packagingScanEvidence("06442001002" + ((gtinCheckDigit("06442001002") + 1) % 10), c).associatesReceiptCode).toBe(false);
  });
  it("sépare faits, preuves et contenu tiers ; rien n'est promouvable sans droits", () => {
    const e = separateEvidence({ gtin: "0058441900557", urls: ["https://www.metro.ca/x"], thirdPartyContent: { text: "fiche" } });
    expect(e.thirdPartyContent).toBeNull();
    expect(e.promotable).toBe(false);
    expect(e.documents[0]!.rights).toBe("link_reference_only");
  });
  it("même produit chez deux enseignes : une identité, deux références", () => {
    expect(universalIdentityKey("58441900557")).toBe(universalIdentityKey("0058441900557"));
    expect(merchantReferenceKey("walmart", "058441900550")).not.toBe(merchantReferenceKey("metro", "058441900550"));
  });
});

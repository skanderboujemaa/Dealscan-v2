import { describe, expect, it } from "vitest";
import { buildMerchantKnowledge, lineStructure, mergeMeaning, mergeStructure } from "@/lib/product-knowledge";

describe("apprentissage rétroactif", () => {
  const alias = { aliasKey: "871091200326", descriptions: ["FROM EDAM", "FROM EDAM"], texts: ["Edam fromage en tranches"], hypothesis: 1 };
  it("ne compte jamais deux fois la même preuve", () => {
    const k = buildMerchantKnowledge("m", [alias, alias, { ...alias, aliasKey: "062891540925", hypothesis: 0 }]);
    expect(k.counts).toEqual({ ean13_without_check: 1, upc_check_digit_replaced: 1 });
    expect(k.abbreviations.get("FROM")!.meanings[0]).toMatchObject({ meaning: "FROMAGE", occurrences: 2 });
    const once = mergeMeaning(null, "POIT", "m", { meaning: "POITRINE", context: "c", provenance: "alias:1" });
    expect(mergeMeaning(once, "POIT", "m", { meaning: "POITRINE", context: "c", provenance: "alias:1" }).meanings[0]!.occurrences).toBe(1);
  });
  it("garde l'incertain au statut observé, jamais universel", () => {
    expect(buildMerchantKnowledge("m", [alias]).profile).toMatchObject({ status: "observed", universal: false });
  });
  it("cumule la structure des tickets sans en faire une règle", () => {
    const a = lineStructure([
      { line_kind: "product", merchant_reference: "062891540925", quantity: 1, total_price: 2.97 },
      { line_kind: "product", merchant_reference: "206011000000", quantity: null, total_price: 5.1, corrected: true },
      { line_kind: "tax", merchant_reference: null, quantity: null, total_price: 0.4 },
      { line_kind: "other", merchant_reference: null, quantity: null, total_price: -1 },
    ]);
    expect(a).toMatchObject({ receipts: 1, lines: 4, withReference: 2, variableWeight: 1, withQuantity: 1, negativeAmounts: 1, corrected: 1, kinds: { product: 2, tax: 1, other: 1 }, referenceLengths: { "12": 2 } });
    expect(mergeStructure(a, a)).toMatchObject({ receipts: 2, lines: 8, kinds: { product: 4 }, referenceLengths: { "12": 4 } });
  });
});

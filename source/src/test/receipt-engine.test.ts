import { describe, expect, it } from "vitest";
import {
  businessFacts,
  classifyBusinessDuplicate,
  normalizeReceipt,
  receiptExtractionSchema,
  reconcileReceipt,
  lineStatus,
  type ReceiptExtraction,
} from "@/lib/receipt-engine";

function extraction(overrides: Partial<ReceiptExtraction> = {}): ReceiptExtraction {
  return {
    rawText: "WALMART\nMILK 3.50\nSUBTOTAL 3.50\nTOTAL 3.50",
    merchant: { name: "Walmart", country: "CA", region: "QC", storeNumber: "1001" },
    purchase: { date: "2026-12-11", time: "10:30", transactionNumber: "TX-9", currency: "CAD" },
    lines: [
      { lineNumber: 1, kind: "product", description: "MILK 2L", merchantReference: null, upc: null, ean: null, sku: null, quantity: 1, unitPriceCents: 350, totalPriceCents: 350 },
      { lineNumber: 2, kind: "subtotal", description: "SUBTOTAL", merchantReference: null, upc: null, ean: null, sku: null, quantity: null, unitPriceCents: null, totalPriceCents: 350 },
      { lineNumber: 3, kind: "total", description: "TOTAL", merchantReference: null, upc: null, ean: null, sku: null, quantity: null, unitPriceCents: null, totalPriceCents: 350 },
    ],
    totals: { subtotalCents: 350, discountCents: null, couponCents: null, taxCents: 0, depositCents: 0, returnCents: null, totalCents: 350 },
    warnings: [],
    ...overrides,
  };
}

describe("Receipt extraction and reconciliation", () => {
  it("keeps unknown values null instead of inventing them", () => {
    const receipt = extraction();
    receipt.merchant.storeNumber = null;
    receipt.lines[0]!.upc = null;
    const parsed = receiptExtractionSchema.parse(receipt);
    expect(parsed.merchant.storeNumber).toBeNull();
    expect(parsed.lines[0]!.upc).toBeNull();
  });

  it("normalizes the real Walmart date and Canadian dollar symbol without guessing", () => {
    const receipt = extraction();
    receipt.purchase.date = "12/10/26";
    receipt.purchase.currency = "$";
    const normalized = normalizeReceipt(receipt);
    expect(normalized.purchase.date).toBe("2026-12-10");
    expect(normalized.purchase.currency).toBe("CAD");
  });

  it("reads the printed Walmart date and dollar sign when the OCR leaves their normalized fields null", () => {
    const receipt = extraction();
    receipt.purchase.date = null;
    receipt.purchase.currency = null;
    receipt.merchant.country = null;
    receipt.rawText = "SURVEY.WALMART.CA\nTOTAL 3,50 $\n12/10/26 19:16:23";
    const normalized = normalizeReceipt(receipt);
    expect(normalized.purchase.date).toBe("2026-12-10");
    expect(normalized.purchase.currency).toBe("CAD");
  });

  it("leaves an ambiguous short date unknown for another merchant", () => {
    const receipt = extraction();
    receipt.merchant.name = "Autre";
    receipt.purchase.date = "12/10/26";
    expect(normalizeReceipt(receipt).purchase.date).toBeNull();
  });

  it("counts product and accounting lines and balances a multiple-quantity receipt", () => {
    const receipt = extraction();
    receipt.lines[0]!.quantity = 2;
    receipt.lines[0]!.unitPriceCents = 175;
    const result = reconcileReceipt(receipt);
    expect(result.status).toBe("balanced");
    expect(result.countedLines).toBe(3);
    expect(result.differenceCents).toBe(0);
  });

  it("keeps OCR warnings separate from accounting discrepancies", () => {
    const receipt = extraction();
    receipt.warnings = ["Une zone est moins lisible."];
    expect(reconcileReceipt(receipt).issues).toEqual([]);
    expect(receipt.warnings).toEqual(["Une zone est moins lisible."]);
  });

  it("reports an exact cent discrepancy without correcting it", () => {
    const receipt = extraction();
    receipt.totals.totalCents = 351;
    const result = reconcileReceipt(receipt);
    expect(result.status).toBe("mismatch");
    expect(result.differenceCents).toBe(1);
  });

  it("marks a missing line amount incomplete", () => {
    const receipt = extraction();
    receipt.lines[0]!.totalPriceCents = null;
    const result = reconcileReceipt(receipt);
    expect(result.status).toBe("incomplete");
    expect(result.missingAmountLines).toEqual([1]);
  });

  it("does not invent quantity one when the receipt omits it", () => {
    const receipt = extraction();
    receipt.lines[0]!.quantity = null;
    expect(lineStatus(receipt.lines[0]!, receipt.lines)).toBe("extracted");
    expect(receipt.lines[0]!.quantity).toBeNull();
  });

  it("counts both printed lines of a weighted product without requiring a price on the heading", () => {
    const receipt = extraction();
    receipt.lines = [
      { lineNumber: 1, kind: "product", description: "POIT. POULET 222877000000", merchantReference: "222877000000", upc: null, ean: null, sku: null, quantity: null, unitPriceCents: null, totalPriceCents: null },
      { lineNumber: 2, kind: "product", description: "0,728 kg @ 13,98 $/kg", merchantReference: null, upc: null, ean: null, sku: null, quantity: 0.728, unitPriceCents: 1398, totalPriceCents: 1018 },
      { lineNumber: 3, kind: "subtotal", description: "SOUS-TOTAL", merchantReference: null, upc: null, ean: null, sku: null, quantity: null, unitPriceCents: null, totalPriceCents: 1018 },
      { lineNumber: 4, kind: "total", description: "TOTAL", merchantReference: null, upc: null, ean: null, sku: null, quantity: null, unitPriceCents: null, totalPriceCents: 1018 },
    ];
    receipt.totals.subtotalCents = 1018;
    receipt.totals.totalCents = 1018;
    const result = reconcileReceipt(receipt);
    expect(result.status).toBe("balanced");
    expect(result.countedLines).toBe(4);
    expect(result.missingAmountLines).toEqual([]);
  });

  it("rejects duplicate or non-consecutive line numbers", () => {
    const receipt = extraction();
    receipt.lines[1]!.lineNumber = 1;
    expect(receiptExtractionSchema.safeParse(receipt).success).toBe(false);
  });
});

describe("Business duplicate detection", () => {
  it("marks the same store, transaction, date and total as certain", () => {
    const a = businessFacts(normalizeReceipt(extraction()));
    const b = businessFacts(normalizeReceipt(extraction()));
    expect(classifyBusinessDuplicate(a, b).status).toBe("certain");
  });

  it("never merges two purchases on amount alone", () => {
    const a = businessFacts(normalizeReceipt(extraction()));
    const changed = extraction();
    changed.purchase.transactionNumber = "OTHER";
    changed.lines[0]!.description = "BREAD";
    const b = businessFacts(normalizeReceipt(changed));
    expect(a.totalCents).toBe(b.totalCents);
    expect(classifyBusinessDuplicate(a, b).status).toBe("none");
  });

  it("asks for confirmation when store is missing but transaction matches", () => {
    const a = businessFacts(normalizeReceipt(extraction()));
    const changed = extraction();
    changed.merchant.storeNumber = null;
    const b = businessFacts(normalizeReceipt(changed));
    expect(classifyBusinessDuplicate(a, b).status).toBe("probable");
  });

  it("asks for confirmation when composition matches without a transaction number", () => {
    const a = businessFacts(normalizeReceipt(extraction()));
    const changed = extraction();
    changed.purchase.transactionNumber = null;
    changed.merchant.storeNumber = null;
    const b = businessFacts(normalizeReceipt(changed));
    expect(classifyBusinessDuplicate(a, b).status).toBe("probable");
  });

  it("does not equate different products with the same price", () => {
    const a = businessFacts(normalizeReceipt(extraction()));
    const changed = extraction();
    changed.purchase.transactionNumber = null;
    changed.merchant.storeNumber = null;
    changed.lines[0]!.description = "BREAD";
    const b = businessFacts(normalizeReceipt(changed));
    expect(classifyBusinessDuplicate(a, b).status).toBe("none");
  });
});

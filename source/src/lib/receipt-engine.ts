import { z } from "zod";

const nullableText = z.string().max(500).nullable();
const nullableMoney = z.number().int().min(-100_000_000).max(100_000_000).nullable();
const lineKinds = ["product", "discount", "coupon", "tax", "deposit", "return", "subtotal", "total", "other"] as const;

export const receiptLineSchema = z.strictObject({
  lineNumber: z.number().int().positive(),
  kind: z.enum(lineKinds),
  description: z.string().min(1).max(1000),
  merchantReference: nullableText,
  upc: nullableText,
  ean: nullableText,
  sku: nullableText,
  quantity: z.number().positive().max(100_000).nullable(),
  unitPriceCents: z.number().int().nonnegative().max(100_000_000).nullable(),
  totalPriceCents: nullableMoney,
});

export const receiptExtractionSchema = z.strictObject({
  rawText: z.string().min(1).max(1_000_000),
  merchant: z.strictObject({
    name: nullableText,
    country: nullableText,
    region: nullableText,
    storeNumber: nullableText,
  }),
  purchase: z.strictObject({
    date: nullableText,
    time: nullableText,
    transactionNumber: nullableText,
    currency: nullableText,
  }),
  lines: z.array(receiptLineSchema).min(1).max(2000),
  totals: z.strictObject({
    subtotalCents: nullableMoney,
    discountCents: nullableMoney,
    couponCents: nullableMoney,
    taxCents: nullableMoney,
    depositCents: nullableMoney,
    returnCents: nullableMoney,
    totalCents: nullableMoney,
  }),
  warnings: z.array(z.string().max(500)).max(100),
}).superRefine((value, ctx) => {
  const seen = new Set<number>();
  for (const [index, line] of value.lines.entries()) {
    if (seen.has(line.lineNumber)) {
      ctx.addIssue({ code: "custom", message: `Numéro de ligne dupliqué: ${line.lineNumber}`, path: ["lines", index, "lineNumber"] });
    }
    seen.add(line.lineNumber);
    if (line.lineNumber !== index + 1) {
      ctx.addIssue({ code: "custom", message: "Les lignes doivent être numérotées consécutivement à partir de 1", path: ["lines", index, "lineNumber"] });
    }
  }
});

export type ReceiptLine = z.infer<typeof receiptLineSchema>;
export type ReceiptExtraction = z.infer<typeof receiptExtractionSchema>;

export interface NormalizedReceipt extends ReceiptExtraction {
  reconciliation: ReceiptReconciliation;
}

export interface ReceiptReconciliation {
  status: "balanced" | "mismatch" | "incomplete";
  computedCents: number | null;
  declaredTotalCents: number | null;
  differenceCents: number | null;
  countedLines: number;
  missingAmountLines: number[];
  issues: string[];
}

const accountingKinds = new Set(["subtotal", "total", "other"]);
const identityKinds = new Set(["product", "return"]);

function isWeightDetail(line: ReceiptLine): boolean {
  return line.kind === "product"
    && line.totalPriceCents != null
    && line.quantity != null
    && /\d+[,.]\d+\s*(kg|g|lb)\b/i.test(line.description);
}

function isWeightedProductHeading(lines: readonly ReceiptLine[], index: number): boolean {
  const line = lines[index];
  const next = lines[index + 1];
  return !!line && !!next && line.kind === "product" && line.totalPriceCents == null && isWeightDetail(next);
}

export function reconcileReceipt(receipt: ReceiptExtraction): ReceiptReconciliation {
  const countable = receipt.lines.filter((line) => !accountingKinds.has(line.kind));
  const missingAmountLines = countable.filter((line) => line.totalPriceCents == null && !isWeightedProductHeading(receipt.lines, line.lineNumber - 1)).map((line) => line.lineNumber);
  const computedCents = missingAmountLines.length === 0 && countable.length > 0
    ? countable.reduce((sum, line) => sum + (line.totalPriceCents ?? 0), 0)
    : null;
  const declared = receipt.totals.totalCents;
  const differenceCents = computedCents != null && declared != null ? declared - computedCents : null;
  const issues: string[] = [];
  if (missingAmountLines.length > 0) issues.push("Certaines lignes n'ont pas de montant lisible.");
  if (declared == null) issues.push("Le total du ticket est inconnu.");
  if (differenceCents != null && differenceCents !== 0) issues.push(`Écart de ${differenceCents} cents entre les lignes et le total.`);
  return {
    status: differenceCents == null ? "incomplete" : differenceCents === 0 ? "balanced" : "mismatch",
    computedCents,
    declaredTotalCents: declared,
    differenceCents,
    countedLines: receipt.lines.length,
    missingAmountLines,
    issues,
  };
}

function cleanText(value: string | null): string | null {
  if (value == null) return null;
  const cleaned = value.trim().replace(/\s+/g, " ");
  return cleaned.length > 0 ? cleaned : null;
}

function comparisonText(value: string | null): string | null {
  return cleanText(value)?.toLocaleUpperCase("fr-CA") ?? null;
}

function normalizeCountry(value: string | null): string | null {
  const country = comparisonText(value);
  if (!country) return null;
  if (country === "CA" || country === "CAN" || country === "CANADA") return "CA";
  return /^[A-Z]{2}$/.test(country) ? country : null;
}

function normalizeDate(value: string | null, merchantName: string | null, country: string | null): string | null {
  const date = cleanText(value);
  if (!date) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(date);
  if (!match) return null;
  const first = Number(match[1]);
  const second = Number(match[2]);
  const year = Number(match[3]!.length === 2 ? `20${match[3]}` : match[3]);
  let month = 0;
  let day = 0;
  if (first > 12 && second <= 12) {
    day = first;
    month = second;
  } else if (second > 12 && first <= 12) {
    month = first;
    day = second;
  } else if (comparisonText(merchantName) === "WALMART" && country === "CA") {
    month = first;
    day = second;
  } else {
    return null;
  }
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCFullYear() !== year || candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day) return null;
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
}

function normalizeTime(value: string | null): string | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(cleanText(value) ?? "");
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] == null ? null : Number(match[3]);
  if (hour > 23 || minute > 59 || (second != null && second > 59)) return null;
  return `${match[1]!.padStart(2, "0")}:${match[2]}${match[3] ? `:${match[3]}` : ""}`;
}

function normalizeCurrency(value: string | null, country: string | null): string | null {
  const currency = comparisonText(value)?.replace(/\s+/g, "") ?? null;
  if (!currency) return null;
  if (/^[A-Z]{3}$/.test(currency)) return currency;
  if (currency.includes("CAD") || currency.includes("CDN")) return "CAD";
  if (currency === "$" && country === "CA") return "CAD";
  if (currency === "€") return "EUR";
  return null;
}

export function normalizeReceipt(receipt: ReceiptExtraction): NormalizedReceipt {
  const isCanadianWalmart = comparisonText(receipt.merchant.name) === "WALMART"
    && (receipt.rawText.toLocaleUpperCase("fr-CA").includes("WALMART.CA") || comparisonText(receipt.merchant.region) === "QC");
  const country = normalizeCountry(receipt.merchant.country ?? (isCanadianWalmart ? "CA" : null));
  const rawDate = comparisonText(receipt.merchant.name) === "WALMART" && country === "CA"
    ? /\b(\d{1,2}\/\d{1,2}\/\d{2,4})\b/.exec(receipt.rawText)?.[1] ?? null
    : null;
  const date = normalizeDate(receipt.purchase.date ?? rawDate, receipt.merchant.name, country);
  const time = normalizeTime(receipt.purchase.time);
  const currency = normalizeCurrency(receipt.purchase.currency ?? (country === "CA" && receipt.rawText.includes("$") ? "$" : null), country);
  const warnings = [...receipt.warnings];
  if (receipt.merchant.country && !country) warnings.push("Pays non normalisé.");
  if (receipt.purchase.date && !date) warnings.push("Date non normalisée sans interprétation ambiguë.");
  if (receipt.purchase.time && !time) warnings.push("Heure non normalisée.");
  if (receipt.purchase.currency && !currency) warnings.push("Devise non normalisée.");
  const normalized: ReceiptExtraction = {
    ...receipt,
    warnings,
    merchant: {
      name: cleanText(receipt.merchant.name),
      country,
      region: cleanText(receipt.merchant.region),
      storeNumber: cleanText(receipt.merchant.storeNumber),
    },
    purchase: {
      date,
      time,
      transactionNumber: cleanText(receipt.purchase.transactionNumber),
      currency,
    },
    lines: receipt.lines.map((line) => ({
      ...line,
      description: cleanText(line.description) ?? line.description,
      merchantReference: cleanText(line.merchantReference),
      upc: cleanText(line.upc),
      ean: cleanText(line.ean),
      sku: cleanText(line.sku),
    })),
  };
  return { ...normalized, reconciliation: reconcileReceipt(normalized) };
}

export interface BusinessReceiptFacts {
  merchantName: string | null;
  storeNumber: string | null;
  transactionNumber: string | null;
  purchaseDate: string | null;
  purchaseTime: string | null;
  totalCents: number | null;
  lines: readonly Pick<ReceiptLine, "kind" | "description" | "quantity" | "totalPriceCents">[];
}

export function businessFacts(receipt: NormalizedReceipt): BusinessReceiptFacts {
  return {
    merchantName: receipt.merchant.name,
    storeNumber: receipt.merchant.storeNumber,
    transactionNumber: receipt.purchase.transactionNumber,
    purchaseDate: receipt.purchase.date,
    purchaseTime: receipt.purchase.time,
    totalCents: receipt.totals.totalCents,
    lines: receipt.lines.filter((line) => identityKinds.has(line.kind)),
  };
}

function sameNullable(a: string | null, b: string | null): boolean {
  return a != null && b != null && comparisonText(a) === comparisonText(b);
}

function sameComposition(a: BusinessReceiptFacts, b: BusinessReceiptFacts): boolean {
  if (a.lines.length === 0 || a.lines.length !== b.lines.length) return false;
  const serialize = (facts: BusinessReceiptFacts) => facts.lines.map((line) => ({
    kind: line.kind,
    description: comparisonText(line.description),
    quantity: line.quantity,
    totalPriceCents: line.totalPriceCents,
  }));
  return JSON.stringify(serialize(a)) === JSON.stringify(serialize(b));
}

export type DuplicateVerdict = {
  status: "none" | "certain" | "probable";
  reasons: string[];
};

/** Never treats amount equality alone as proof of a duplicate. */
export function classifyBusinessDuplicate(a: BusinessReceiptFacts, b: BusinessReceiptFacts): DuplicateVerdict {
  const sameMerchant = sameNullable(a.merchantName, b.merchantName);
  const sameDate = a.purchaseDate != null && a.purchaseDate === b.purchaseDate;
  const sameTotal = a.totalCents != null && a.totalCents === b.totalCents;
  const sameTransaction = sameNullable(a.transactionNumber, b.transactionNumber);
  const bothStores = a.storeNumber != null && b.storeNumber != null;
  const sameStore = sameNullable(a.storeNumber, b.storeNumber);
  if (sameMerchant && sameDate && sameTotal && sameTransaction && sameStore) {
    return { status: "certain", reasons: ["Enseigne, magasin, transaction, date et total identiques."] };
  }
  if (sameMerchant && sameDate && sameTotal && sameTransaction && !bothStores) {
    return { status: "probable", reasons: ["Transaction, enseigne, date et total identiques; magasin à confirmer."] };
  }
  if (sameMerchant && sameDate && sameTotal && sameComposition(a, b)) {
    return { status: "probable", reasons: ["Enseigne, date, total et composition identiques; transaction à confirmer."] };
  }
  return { status: "none", reasons: [] };
}

function fingerprintPart(value: string | number | null): string {
  return value == null ? "unknown" : String(value).trim().toLocaleUpperCase("fr-CA");
}

/** Non-security fingerprint used only to narrow candidates; full facts decide the verdict. */
export function businessFingerprint(facts: BusinessReceiptFacts): string | null {
  if (!facts.merchantName || !facts.purchaseDate || facts.totalCents == null) return null;
  const source = JSON.stringify([
    fingerprintPart(facts.merchantName), fingerprintPart(facts.storeNumber),
    fingerprintPart(facts.transactionNumber), facts.purchaseDate,
    fingerprintPart(facts.purchaseTime), facts.totalCents,
    facts.lines.map((line) => [line.kind, fingerprintPart(line.description), line.quantity, line.totalPriceCents]),
  ]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a32:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function centsToUnits(cents: number | null): number | null {
  return cents == null ? null : cents / 100;
}

export function lineStatus(line: ReceiptLine, allLines: readonly ReceiptLine[] = [line]): "extracted" | "needs_review" {
  if (line.kind === "product" && isWeightedProductHeading(allLines, line.lineNumber - 1)) return "extracted";
  if (line.kind === "product" && line.totalPriceCents == null) return "needs_review";
  if (!accountingKinds.has(line.kind) && line.totalPriceCents == null) return "needs_review";
  return "extracted";
}

const ITEM_COUNT_RE = /(?:ARTICLES?\s+VENDUS?|ITEMS?\s+SOLD|NOMBRE\s+D['’ ]?ARTICLES?|NB\.?\s*(?:D['’])?ARTICLES?|NUMBER\s+OF\s+ITEMS)\s*[:=]?\s*(\d{1,3})\b/i;
export const QUANTITY_FROM_ITEM_COUNT = "Quantité 1 prouvée par le nombre d'articles imprimé sur le ticket";

/** Quantités non imprimées mais prouvées par le ticket lui-même : quand le nombre d'articles vendus imprimé
 * est exactement le nombre de lignes produit (quantités lues comprises), chaque ligne sans quantité vaut une unité.
 * Tout autre cas reste inconnu : aucune quantité n'est supposée. Vaut pour toute enseigne. */
export function quantitiesProvenByItemCount(lines: readonly { lineNumber: number; kind: string; quantity: number | null; hasAmount: boolean }[], rawText: string): Set<number> {
  const printed = Number(ITEM_COUNT_RE.exec(rawText)?.[1] ?? NaN);
  if (!Number.isInteger(printed) || printed <= 0 || lines.some((l) => l.kind === "return")) return new Set();
  // Un frais de caisse (sac) est compté par la caisse parmi les articles vendus.
  const products = lines.filter((l) => (l.kind === "product" || l.kind === "fee") && l.hasAmount);
  const unknown = products.filter((l) => l.quantity == null);
  const proven = (set: number[]) => new Set(set.filter((n) => lines.find((l) => l.lineNumber === n)?.kind === "product"));
  const known = products.filter((l) => l.quantity != null).reduce((sum, l) => sum + (Number.isInteger(l.quantity) ? l.quantity! : 1), 0);
  return unknown.length > 0 && printed - known === unknown.length ? proven(unknown.map((l) => l.lineNumber)) : new Set();
}

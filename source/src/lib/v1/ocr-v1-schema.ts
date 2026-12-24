// Sortie structurée de l'OCR V1 : schéma STRICT (aucun champ en plus, aucun type approximatif).
// Une réponse invalide est refusée proprement (code stable), jamais « réparée » ni devinée.
import { z } from "zod";
import type { ReceiptExtraction } from "../receipt-engine";

const text = (max: number) => z.string().trim().min(1).max(max).nullable();
const cents = z.number().int().min(0).max(100_000_000).nullable();

export const ocrV1ItemSchema = z.strictObject({
  description: z.string().trim().min(1).max(200),
  /** Tel qu'imprimé ; jamais corrigé par le modèle (O/0, I/1 restent tels quels, contrôlés ensuite). */
  sku: text(40),
  quantity: z.number().positive().max(10_000).nullable(),
  unitPriceCents: cents,
  totalPriceCents: z.number().int().min(-100_000_000).max(100_000_000).nullable(),
});

export const ocrV1Schema = z.strictObject({
  merchant: z.strictObject({ name: text(120), storeNumber: text(40) }),
  /** AAAA-MM-JJ tel que lu, ou null si illisible. Aucune date devinée. */
  purchaseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  totals: z.strictObject({
    subtotalCents: cents,
    discountCents: cents,
    taxCents: cents,
    totalCents: cents,
  }),
  items: z.array(ocrV1ItemSchema).min(1).max(300),
});
export type OcrV1Reading = z.infer<typeof ocrV1Schema>;

/** Même contrat, en JSON Schema, pour imposer la forme de la réponse au futur fournisseur réel. */
export const OCR_V1_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["merchant", "purchaseDate", "totals", "items"],
  properties: {
    merchant: {
      type: "object",
      additionalProperties: false,
      required: ["name", "storeNumber"],
      properties: { name: { type: ["string", "null"] }, storeNumber: { type: ["string", "null"] } },
    },
    purchaseDate: {
      type: ["string", "null"],
      description: "AAAA-MM-JJ tel qu'imprimé, null si illisible",
    },
    totals: {
      type: "object",
      additionalProperties: false,
      required: ["subtotalCents", "discountCents", "taxCents", "totalCents"],
      properties: Object.fromEntries(
        ["subtotalCents", "discountCents", "taxCents", "totalCents"].map((k) => [
          k,
          { type: ["integer", "null"] },
        ]),
      ),
    },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["description", "sku", "quantity", "unitPriceCents", "totalPriceCents"],
        properties: {
          description: { type: "string" },
          sku: { type: ["string", "null"], description: "Tel qu'imprimé, sans correction" },
          quantity: { type: ["number", "null"] },
          unitPriceCents: { type: ["integer", "null"] },
          totalPriceCents: { type: ["integer", "null"] },
        },
      },
    },
  },
} as const;

/** Consigne du futur fournisseur réel : lire, ne rien deviner, laisser null ce qui est illisible. */
export const OCR_V1_INSTRUCTIONS = [
  "Tu lis un ticket de caisse canadien. Retourne uniquement le JSON demandé.",
  "Recopie le nom de l'enseigne et le numéro de magasin tels qu'imprimés.",
  "Date d'achat au format AAAA-MM-JJ ; null si elle est illisible ou absente. Ne devine jamais une date.",
  "Montants en cents (entiers). Taxes additionnées dans taxCents. null si illisible.",
  "Pour chaque article : description, SKU tel qu'imprimé (sans corriger aucun caractère), quantité, prix unitaire, prix total.",
].join("\n");

export type OcrParseFailure = "invalid_json" | "invalid_schema";
export type OcrParse = { ok: true; reading: OcrV1Reading } | { ok: false; code: OcrParseFailure };

/** Refus propre : texte non JSON ou forme non conforme. Rien n'est complété. */
export function parseOcrV1(textOut: string): OcrParse {
  let json: unknown;
  try {
    json = JSON.parse(textOut);
  } catch {
    return { ok: false, code: "invalid_json" };
  }
  const r = ocrV1Schema.safeParse(json);
  return r.success ? { ok: true, reading: r.data } : { ok: false, code: "invalid_schema" };
}

/** Vers le format du moteur de tickets existant (lignes produit, puis sous-total, rabais, taxes, total). */
export function toReceiptExtraction(r: OcrV1Reading): ReceiptExtraction {
  const lines: ReceiptExtraction["lines"] = [];
  const push = (
    kind: ReceiptExtraction["lines"][number]["kind"],
    description: string,
    v: Partial<ReceiptExtraction["lines"][number]>,
  ) =>
    lines.push({
      lineNumber: lines.length + 1,
      kind,
      description,
      merchantReference: null,
      upc: null,
      ean: null,
      sku: null,
      quantity: null,
      unitPriceCents: null,
      totalPriceCents: null,
      ...v,
    });
  for (const it of r.items)
    push("product", it.description, {
      sku: it.sku,
      quantity: it.quantity,
      unitPriceCents: it.unitPriceCents,
      totalPriceCents: it.totalPriceCents,
    });
  if (r.totals.subtotalCents != null)
    push("subtotal", "SOUS-TOTAL", { totalPriceCents: r.totals.subtotalCents });
  if (r.totals.discountCents)
    push("discount", "RABAIS", { totalPriceCents: -r.totals.discountCents });
  if (r.totals.taxCents != null) push("tax", "TAXES", { totalPriceCents: r.totals.taxCents });
  if (r.totals.totalCents != null) push("total", "TOTAL", { totalPriceCents: r.totals.totalCents });
  return {
    rawText: "Lecture OCR structurée (V1).",
    merchant: {
      name: r.merchant.name,
      country: "CA",
      region: null,
      storeNumber: r.merchant.storeNumber,
    },
    purchase: { date: r.purchaseDate, time: null, transactionNumber: null, currency: "CAD" },
    lines,
    totals: {
      subtotalCents: r.totals.subtotalCents,
      discountCents: r.totals.discountCents,
      couponCents: null,
      taxCents: r.totals.taxCents,
      depositCents: null,
      returnCents: null,
      totalCents: r.totals.totalCents,
    },
    warnings: [],
  };
}

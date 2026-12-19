// Knowledge Engine — connaissance universelle produit vs connaissance propre à chaque enseigne.
// Règles pures : aucune IA, aucun appel externe. Les abréviations ne confirment jamais un produit.
import { textTokens } from "./product-identity";
import { canonicalKnowledgeGtin, sameKnowledgeGtin } from "./x1-intelligence";

/** Ordre de résolution d'identité ; la recherche GTIN n'est plus limitée à l'enseigne d'achat. */
export const IDENTITY_ORDER = ["dealscan_library", "merchant_alias", "gtin_any_merchant", "enriched_description", "attribute_crosscheck", "decision"] as const;

export type Meaning = { meaning: string; context: string; provenance: string; confidence: number; occurrences: number };
export type AbbreviationEntry = { abbr: string; merchantId: string; meanings: Meaning[] };

/** Apprend depuis une correspondance confirmée : chaque mot du ticket qui débute un mot de la fiche. */
export function learnAbbreviations(receiptDescription: string, productTexts: (string | null | undefined)[], context: string, provenance: string) {
  const words = [...new Set(productTexts.filter(Boolean).flatMap((t) => textTokens(t as string)))];
  const out: { abbr: string; meaning: string; context: string; provenance: string }[] = [];
  for (const t of textTokens(receiptDescription)) {
    const w = words.find((x) => x.startsWith(t) && x !== t);
    if (w) out.push({ abbr: t, meaning: w, context, provenance });
  }
  return out;
}

/** Fusion : plusieurs significations par abréviation ; la confiance croît avec les observations, sans jamais atteindre 1. */
export function mergeMeaning(entry: AbbreviationEntry | null, abbr: string, merchantId: string, m: { meaning: string; context: string; provenance: string }): AbbreviationEntry {
  const meanings = [...(entry?.meanings ?? [])];
  const i = meanings.findIndex((x) => x.meaning === m.meaning && x.context === m.context);
  // Une même preuve rejouée n'est jamais recomptée.
  if (i >= 0 && meanings[i]!.provenance === m.provenance) return { abbr, merchantId, meanings };
  const occ = (i >= 0 ? meanings[i]!.occurrences : 0) + 1;
  const next = { ...m, occurrences: occ, confidence: Math.round((occ / (occ + 1)) * 100) / 100 };
  if (i >= 0) meanings[i] = next; else meanings.push(next);
  return { abbr, merchantId, meanings: meanings.sort((a, b) => b.confidence - a.confidence) };
}

/** Expansion = hypothèses de recherche uniquement ; le résultat est marqué non probant. */
export function expandDescription(desc: string, dict: Map<string, AbbreviationEntry>) {
  return { probative: false as const, tokens: textTokens(desc).map((t) => ({ token: t, meanings: dict.get(t)?.meanings.map((m) => m.meaning) ?? [] })) };
}

export type CodeTransform = "upc_check_digit_replaced" | "ean13_without_check" | "full_upc" | "variable_weight" | "unrecognized";
/** Quelle hypothèse de classifyReceiptCode a été corroborée (index 0,1,2). */
export const transformForHypothesis = (i: number): CodeTransform => (["upc_check_digit_replaced", "ean13_without_check", "full_upc"] as const)[i] ?? "unrecognized";

/** Profil par enseigne : observé, jamais règle universelle ; devient « habituel » seulement après assez de preuves et sans contre-exemple dominant. */
export function codeProfile(counts: Partial<Record<CodeTransform, number>>, minObservations = 10) {
  const total = Object.values(counts).reduce((a, b) => a + (b ?? 0), 0);
  const [top, n] = (Object.entries(counts) as [CodeTransform, number][]).sort((a, b) => b[1] - a[1])[0] ?? ["unrecognized", 0];
  return { dominant: top, share: total ? n / total : 0, total, status: total >= minObservations && n / total >= 0.9 ? "habitual" : "observed", universal: false as const };
}

/** Lecture volontaire du code-barres d'un emballage : confirme l'association code ↔ référence seulement si l'hypothèse correspond. */
export function packagingScanEvidence(scannedGtin: string, candidateGtins: string[]) {
  const canonical = canonicalKnowledgeGtin(scannedGtin);
  const s = canonical ? (canonical.startsWith("0") ? canonical.slice(1) : canonical) : scannedGtin;
  const match = candidateGtins.some(g => sameKnowledgeGtin(g, scannedGtin));
  return { kind: "user_packaging_scan" as const, gtin: s, associatesReceiptCode: match };
}

/** Séparation des droits : faits d'identification, preuves documentaires (liens), contenu tiers (jamais copié sans droit). */
export function separateEvidence(input: { gtin: string | null; brand?: string | null; quantity?: string | null; urls?: string[]; thirdPartyContent?: unknown; rightsValidated?: boolean }) {
  return {
    facts: { gtin: input.gtin, brand: input.brand ?? null, quantity: input.quantity ?? null },
    documents: (input.urls ?? []).map((url) => ({ url, rights: "link_reference_only" as const })),
    thirdPartyContent: input.rightsValidated ? input.thirdPartyContent ?? null : null,
    promotable: !!input.rightsValidated,
  };
}

/** Identité universelle partagée, références et contextes tarifaires propres à chaque enseigne. */
export const universalIdentityKey = (gtin: string) => `gtin:${gtin.padStart(14, "0")}`;
export const merchantReferenceKey = (merchantId: string, receiptCode: string) => `${merchantId}|${receiptCode}`;

/** Rejeu déterministe : chaque correspondance confirmée compte une seule fois, quel que soit le nombre de tickets ou de relances. */
export function buildMerchantKnowledge(merchantId: string, aliases: { aliasKey: string; descriptions: string[]; texts: (string | null | undefined)[]; hypothesis: number }[]) {
  const abbreviations = new Map<string, AbbreviationEntry>();
  const counts: Partial<Record<CodeTransform, number>> = {};
  const seen = new Set<string>();
  for (const a of aliases) {
    if (seen.has(a.aliasKey)) continue;
    seen.add(a.aliasKey);
    const t = transformForHypothesis(a.hypothesis);
    counts[t] = (counts[t] ?? 0) + 1;
    const learned = new Set<string>();
    for (const l of learnAbbreviations([...new Set(a.descriptions)].join(" "), a.texts, "product_name", `alias:${a.aliasKey}`)) {
      if (learned.has(`${l.abbr}>${l.meaning}`)) continue;
      learned.add(`${l.abbr}>${l.meaning}`);
      abbreviations.set(l.abbr, mergeMeaning(abbreviations.get(l.abbr) ?? null, l.abbr, merchantId, l));
    }
  }
  return { abbreviations, counts, profile: codeProfile(counts) };
}

/** Structure observée des tickets d'une enseigne : des fréquences, jamais des règles confirmées. */
export type StructureStats = { receipts: number; lines: number; kinds: Record<string, number>; referenceLengths: Record<string, number>; withReference: number; withQuantity: number; variableWeight: number; negativeAmounts: number; corrected: number };
type StructureLine = { line_kind: string; merchant_reference: string | null; quantity: number | null; total_price: number | null; corrected?: boolean };
const bump = (o: Record<string, number>, k: string, n = 1) => { o[k] = (o[k] ?? 0) + n; };

export function lineStructure(lines: StructureLine[]): StructureStats {
  const s: StructureStats = { receipts: 1, lines: lines.length, kinds: {}, referenceLengths: {}, withReference: 0, withQuantity: 0, variableWeight: 0, negativeAmounts: 0, corrected: 0 };
  for (const l of lines) {
    bump(s.kinds, l.line_kind);
    const ref = (l.merchant_reference ?? "").replace(/\s/g, "");
    if (ref) { s.withReference++; bump(s.referenceLengths, String(ref.length)); if (/^2\d{11}$/.test(ref)) s.variableWeight++; }
    if (l.quantity != null) s.withQuantity++;
    if ((l.total_price ?? 0) < 0) s.negativeAmounts++;
    if (l.corrected) s.corrected++;
  }
  return s;
}

export function mergeStructure(a: StructureStats | null, b: StructureStats): StructureStats {
  if (!a) return b;
  const kinds = { ...a.kinds }; const referenceLengths = { ...a.referenceLengths };
  for (const [k, n] of Object.entries(b.kinds)) bump(kinds, k, n);
  for (const [k, n] of Object.entries(b.referenceLengths)) bump(referenceLengths, k, n);
  return { receipts: a.receipts + b.receipts, lines: a.lines + b.lines, kinds, referenceLengths, withReference: a.withReference + b.withReference, withQuantity: a.withQuantity + b.withQuantity, variableWeight: a.variableWeight + b.variableWeight, negativeAmounts: a.negativeAmounts + b.negativeAmounts, corrected: a.corrected + b.corrected };
}

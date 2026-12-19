// Product Identity Engine — règles déterministes (aucune IA, aucune donnée inventée).

export type CodeKind = "variable_weight" | "receipt_code_12" | "unrecognized";
export type IdentificationStatus = "confirmed" | "candidate" | "not_identified";

export function gtinCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = Number(body[body.length - 1 - i]);
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidGtin(code: string): boolean {
  if (!/^(?:\d{8}|\d{12,14})$/.test(code)) return false;
  return gtinCheckDigit(code.slice(0, -1)) === Number(code[code.length - 1]);
}

export const toGtin13 = (code: string) => code.padStart(13, "0").slice(-13);

/** Un code imprimé n'est jamais présumé être un UPC : on classe puis on énumère des hypothèses à vérifier. */
export function classifyReceiptCode(code: string | null | undefined): { kind: CodeKind; gtinCandidates: string[]; aliasKey: string } {
  const c = (code ?? "").replace(/\s/g, "");
  if (!/^\d{12}$/.test(c)) return { kind: "unrecognized", gtinCandidates: [], aliasKey: c };
  // Préfixe GS1 2 : poids/prix variable attribué par l'enseigne. Les 6 premiers chiffres (2 + article interne)
  // forment la clé stable; la partie prix/poids varie d'un achat à l'autre et est ignorée.
  if (c.startsWith("2")) return { kind: "variable_weight", gtinCandidates: [], aliasKey: `VW:${c.slice(0, 6)}` };
  const candidates = new Set<string>();
  // Hypothèse 1 : 11 premiers chiffres d'un UPC-A, dernier chiffre imprimé à la place de la clé.
  const upcBody = c.slice(0, 11);
  candidates.add(toGtin13(upcBody + gtinCheckDigit(upcBody)));
  // Hypothèse 2 : 12 premiers chiffres d'un EAN-13 sans clé.
  candidates.add(c + gtinCheckDigit(c));
  // Hypothèse 3 : le code imprimé est déjà un UPC-A complet.
  if (isValidGtin(c)) candidates.add(toGtin13(c));
  return { kind: "receipt_code_12", gtinCandidates: [...candidates], aliasKey: c };
}

const strip = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
export const textTokens = (s: string) => strip(s).split(/[^A-Z]+/).filter((t) => t.length >= 3);

/** Corroboration textuelle : un mot du ticket (≥3 lettres) doit débuter un mot de la fiche officielle. */
export function textEvidence(receiptDescription: string, productTexts: (string | null | undefined)[]) {
  const words = new Set(productTexts.filter(Boolean).flatMap((t) => textTokens(t as string)));
  const matched = [...new Set(textTokens(receiptDescription))].filter((t) => [...words].some((w) => w.startsWith(t)));
  return { matched, corroborated: matched.length > 0 };
}

/** Format imprimé (725G, 2L, 43G…) comparé à la quantité de la fiche; null = aucun format sur le ticket. */
export function quantityEvidence(receiptDescription: string, productQuantity: string | null | undefined): boolean | null {
  const norm = (s: string) => [...s.toUpperCase().replace(",", ".").matchAll(/(\d+(?:\.\d+)?)\s*(KG|G|ML|L)\b/g)]
    .map((m) => { const n = Number(m[1]); const u = m[2]; return u === "KG" ? `${n * 1000}G` : u === "L" ? `${n * 1000}ML` : `${n}${u}`; });
  const onReceipt = norm(receiptDescription);
  if (onReceipt.length === 0) return null;
  const onProduct = norm(productQuantity ?? "");
  // Information absente sur la fiche : inconnue, jamais une contradiction.
  if (onProduct.length === 0) return null;
  return onReceipt.some((q) => onProduct.includes(q));
}

/** Do not strip non-digit characters or truncate packaging indicators. Both codes must be valid GTINs. */
export function exactCatalogGtin(expected: string, returned: unknown): boolean {
  if (typeof returned !== "string" || !isValidGtin(expected) || !isValidGtin(returned)) return false;
  return expected.padStart(14, "0") === returned.padStart(14, "0");
}

/** An explicit incompatible size on any line must not be masked by another matching line. */
export function groupQuantityEvidence(descriptions: string[], quantity: string | null | undefined): boolean | null {
  const evidence = descriptions.map((d) => quantityEvidence(d, quantity));
  return evidence.includes(false) ? false : evidence.includes(true) ? true : null;
}

/** Un seul mot abrégé ne suffit pas : ≥2 mots concordants, ou un mot de ≥5 lettres sans contradiction de format. */
export function decideStatus(found: boolean, matched: string[], quantityMatch: boolean | null = null): IdentificationStatus {
  if (!found) return "not_identified";
  if (quantityMatch === false) return "candidate";
  // Repeated receipt descriptions do not constitute independent evidence.
  matched = [...new Set(matched)];
  // Plusieurs abréviations courtes (TOM, MOZ…) ne suffisent pas : au moins un mot de ≥4 lettres.
  if (matched.length >= 2 && matched.some((t) => t.length >= 4)) return "confirmed";
  if (matched.length === 1 && (matched[0]!.length >= 5 || quantityMatch === true)) return "confirmed";
  return "candidate";
}

/** Une recherche négative expire pour profiter de l'enrichissement des bases externes. */
export const NEGATIVE_LOOKUP_TTL_DAYS = 30;
export const isNegativeExpired = (fetchedAt: string, now = Date.now()) => now - new Date(fetchedAt).getTime() > NEGATIVE_LOOKUP_TTL_DAYS * 86_400_000;

/** Une décision non confirmée est réexaminée si elle a expiré, ou si aucune base ouverte n'a jamais été consultée pour ses codes alors que la consultation est maintenant permise. */
export const shouldReexamineAlias = (a: { status: string; kind: string; expired: boolean; lookupsRecorded: number; lookupsAllowed: boolean }) =>
  a.status !== "confirmed" && a.kind !== "variable_weight" && (a.expired || (a.lookupsAllowed && a.kind !== "unrecognized" && a.lookupsRecorded === 0));

export type PriceContextParts = {
  merchantId: string; productId: string; variantKey?: string; country: string; currency: string;
  seller?: string; zoneKey?: string; channel?: string;
};

/** Clé unique d'un contexte commercial : une collecte par clé, partagée entre tous les achats compatibles. */
export function priceContextKey(p: PriceContextParts) {
  const parts = {
    merchantId: p.merchantId, productId: p.productId, variantKey: p.variantKey ?? "",
    country: p.country.toUpperCase(), currency: p.currency.toUpperCase(),
    seller: p.seller ?? "merchant", zoneKey: p.zoneKey ?? "unknown", channel: p.channel ?? "in_store",
  };
  return {
    ...parts,
    key: [parts.merchantId, parts.productId, parts.variantKey, parts.country, parts.currency, parts.seller, parts.zoneKey, parts.channel].join("|"),
    // Zone inconnue : contexte non complet, donc non mutualisable pour une vérification de prix.
    isComplete: parts.zoneKey !== "unknown",
  };
}

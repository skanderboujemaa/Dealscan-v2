// Reconnaissance TOLÉRANTE de l'enseigne lue sur un ticket, sans jamais deviner.
// - Les noms des 43 enseignes viennent de CA V4 (DealScan_CA_V4.json, NON modifié) ; les alias sont ICI, à part.
// - Le nom lu est normalisé (majuscules, accents, ponctuation, numéro de magasin, « CANADA », « INC », etc.),
//   puis comparé à l'égalité stricte avec les alias normalisés. Aucune approximation (pas de distance d'édition).
// - Aucune enseigne ou plusieurs enseignes possibles = « à confirmer ».

import { STORE_RULES } from "./store-rules";

/** Alias par enseigne (clé = nom exact de CA V4). Écrits tels qu'on peut les lire ; ils sont normalisés à l'usage. */
export const MERCHANT_ALIASES: Readonly<Record<string, readonly string[]>> = {
  Walmart: [
    "WALMART",
    "WAL-MART",
    "WAL MART",
    "WALMART SUPERCENTRE",
    "WALMART SUPERCENTER",
    "WALMART SUPERCENTRE CANADA",
  ],
  IKEA: ["IKEA"],
  Decathlon: ["DECATHLON"],
  "Home Depot": ["HOME DEPOT", "THE HOME DEPOT", "HOME DEPOT CANADA"],
  "Best Buy": ["BEST BUY", "BESTBUY", "BESTBUY.CA", "BEST BUY.CA"],
  Apple: ["APPLE", "APPLE STORE", "APPLE CANADA"],
  "Toys R Us": ["TOYS R US", "TOYSRUS", "TOYS'R'US"],
  Gap: ["GAP"],
  "Old Navy": ["OLD NAVY"],
  "Banana Republic": ["BANANA REPUBLIC"],
  Athleta: ["ATHLETA"],
  Roots: ["ROOTS"],
  Structube: ["STRUCTUBE"],
  "Memory Express": ["MEMORY EXPRESS", "MEMEXPRESS"],
  "Sport Chek": ["SPORT CHEK", "SPORTCHEK", "SPORT-CHEK"],
  "Leon’s": ["LEON'S", "LEONS", "LEON’S", "LEON'S FURNITURE"],
  "The Brick": ["THE BRICK", "BRICK"],
  "Visions Electronics": ["VISIONS ELECTRONICS", "VISIONS"],
  "Costco.ca": ["COSTCO.CA", "COSTCO CA"],
  Uniqlo: ["UNIQLO"],
  "American Eagle": ["AMERICAN EAGLE", "AMERICAN EAGLE OUTFITTERS", "AE"],
  Aerie: ["AERIE"],
  "OFFLINE by Aerie": ["OFFLINE BY AERIE", "OFFLINE"],
  "Carter’s": ["CARTER'S", "CARTERS", "CARTER’S"],
  OshKosh: ["OSHKOSH", "OSHKOSH B'GOSH", "OSH KOSH"],
  Reitmans: ["REITMANS"],
  "RW&CO": ["RW&CO", "RW & CO", "RW AND CO"],
  Penningtons: ["PENNINGTONS"],
  "Shop Santé": ["SHOP SANTE", "SHOPSANTE"],
  "Staples / Bureau en Gros": ["STAPLES", "BUREAU EN GROS", "STAPLES BUREAU EN GROS"],
  SAIL: ["SAIL"],
  "Jack & Jones": ["JACK & JONES", "JACK AND JONES"],
  "United Sport & Cycle": ["UNITED SPORT & CYCLE", "UNITED SPORT AND CYCLE"],
  "Le Grenier": ["LE GRENIER"],
  "Buffalo Jeans": ["BUFFALO JEANS", "BUFFALO DAVID BITTON"],
  "Due West": ["DUE WEST"],
  "Little Canadian": ["LITTLE CANADIAN"],
  "London Drugs": ["LONDON DRUGS"],
  "Linen Chest": ["LINEN CHEST"],
  Anthropologie: ["ANTHROPOLOGIE"],
  "Gap Factory": ["GAP FACTORY", "GAP OUTLET"],
  Lee: ["LEE"],
  "Babies R Us": ["BABIES R US", "BABIESRUS"],
};

/**
 * Ce qui est retiré du nom lu : mots de société, de pays, de magasin. « CANADA » seulement s'il ne reste pas vide
 * (« LITTLE CANADIAN » est un nom, pas un suffixe). Les numéros de magasin (« #960 », « MAGASIN 123 ») sont retirés.
 */
const NOISE = new Set([
  "INC",
  "INCORPORATED",
  "LTD",
  "LTEE",
  "LIMITED",
  "LIMITEE",
  "CORP",
  "CORPORATION",
  "CO",
  "ULC",
  "LLC",
  "CIE",
  "SENC",
  "CANADA",
  "CANADIENNE",
  "CAN",
  "DU",
  "OF",
  "THE",
  "STORE",
  "STORES",
  "MAGASIN",
  "SUCC",
  "SUCCURSALE",
  "BRANCH",
  "NO",
  "NUM",
  "NUMERO",
]);

/** Forme de comparaison : majuscules, sans accents, « & » → « AND », ponctuation retirée, bruit retiré. */
export function normalizeMerchantName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const base = raw
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .replace(/[’`´]/g, "'")
    .replace(/\s*&\s*/g, " AND ")
    .replace(/'S\b/g, "S")
    .replace(/#\s*\d+/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
  if (!base) return null;
  const words = base.split(" ").filter((w) => !/^\d+$/.test(w));
  // « THE » et « CANADA » retirés seulement si un autre mot reste ; « CO » seulement en fin de nom (RW&CO reste lisible).
  const kept = words.filter(
    (w, i) => !NOISE.has(w) || (w === "CO" && i > 0 && words[i - 1] === "AND"),
  );
  const out = (kept.length > 0 ? kept : words).join(" ");
  return out || null;
}

export type MerchantCandidate = { id: string; name: string; aliases: readonly string[] };
export type MerchantRecognition<M extends MerchantCandidate> =
  | { status: "recognized"; merchant: M }
  | { status: "unknown"; merchant: null; candidates: [] }
  | { status: "ambiguous"; merchant: null; candidates: M[] };

/** Toutes les formes normalisées d'une enseigne : son nom, ses alias en base et ceux du fichier d'alias. */
export function merchantForms(m: { name: string; aliases: readonly string[] }): Set<string> {
  const all = [m.name, ...m.aliases, ...(MERCHANT_ALIASES[m.name] ?? [])];
  return new Set(all.map(normalizeMerchantName).filter((x): x is string => !!x));
}

/** Égalité stricte des formes normalisées. Une seule enseigne = reconnue ; zéro = inconnue ; plusieurs = ambiguë. */
export function recognizeMerchant<M extends MerchantCandidate>(
  raw: string | null | undefined,
  merchants: readonly M[],
): MerchantRecognition<M> {
  const k = normalizeMerchantName(raw);
  if (!k) return { status: "unknown", merchant: null, candidates: [] };
  const hits = merchants.filter((m) => merchantForms(m).has(k));
  if (hits.length === 1) return { status: "recognized", merchant: hits[0]! };
  // Ticket combiné (« TOYS R US BABIES R US ») : plusieurs enseignes nommées en entier = ambiguë, jamais choisie.
  if (hits.length === 0) {
    const words = ` ${k} `;
    const inside = merchants.filter((m) =>
      [...merchantForms(m)].some((f) => f.includes(" ") && words.includes(` ${f} `)),
    );
    if (inside.length >= 2) return { status: "ambiguous", merchant: null, candidates: inside };
    return { status: "unknown", merchant: null, candidates: [] };
  }
  return { status: "ambiguous", merchant: null, candidates: hits };
}

/** Format de SKU connu par enseigne : lu dans le fichier de règles à part (data/store-rules/store-rules.json). */
export const SKU_FORMATS: Readonly<Record<string, { pattern: RegExp; label: string }>> =
  Object.fromEntries(
    Object.entries(STORE_RULES)
      .filter(([, r]) => r.skuPattern)
      .map(([name, r]) => [name, { pattern: new RegExp(r.skuPattern!), label: r.skuPattern! }]),
  );

// Bibliothèque CA V4 en lecture seule pour la page Politiques V1. Le fichier DealScan_CA_V4.json est lu tel quel
// (jamais modifié). Une valeur absente ou d'un type inattendu devient null : inconnu, affiché comme inconnu.
import raw from "../../../data/policies/DealScan_CA_V4.json?raw";

export type V1Policy = {
  id: string;
  merchant: string;
  status: "confirmed_scope" | "confirmed_with_review" | null;
  reviewDate: string | null;
  days: number | null;
  memberDays: number | null;
  electronicsDays: number | null;
  salePurchaseDays: number | null;
  competitorDays: number | null;
  start: "purchase" | "delivery_or_pickup" | "receipt_of_goods" | "order" | null;
  channels: string[];
  ownPrice: boolean | null;
  competitorPrice: boolean | null;
  maxAdjustments: number | null;
  conditions: string[];
  exclusions: string[];
  competitorConditions: string[];
  claim: string | null;
  notes: string | null;
  sourceUrls: string[];
  excludedRegions: string[];
};

const STATUSES = ["confirmed_scope", "confirmed_with_review"] as const;
const STARTS = ["purchase", "delivery_or_pickup", "receipt_of_goods", "order"] as const;
export const POLICY_CHANNELS = ["store", "online", "app", "phone"] as const;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);
const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : [];
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
  (list as readonly unknown[]).includes(v) ? (v as T) : null;
/** Lien de source : https uniquement, sinon ignoré. */
const httpsUrls = (v: unknown) => strings(v).filter((u) => /^https:\/\/[^\s]+$/.test(u));

export function toV1Policy(p: Record<string, unknown>): V1Policy | null {
  const id = str(p["id"]);
  const merchant = str(p["merchant"]);
  if (!id || !merchant || p["country"] !== "CA") return null;
  return {
    id,
    merchant,
    status: oneOf(STATUSES, p["policy_status"]),
    reviewDate: str(p["review_date"]),
    days: int(p["days"]),
    memberDays: int(p["member_days"]),
    electronicsDays: int(p["electronics_days"]),
    salePurchaseDays: int(p["sale_purchase_days"]),
    competitorDays: int(p["competitor_days"]),
    start: oneOf(STARTS, p["start"]),
    channels: strings(p["channels"]).filter((c) =>
      (POLICY_CHANNELS as readonly string[]).includes(c),
    ),
    ownPrice: bool(p["own_price"]),
    competitorPrice: bool(p["competitor_price"]),
    maxAdjustments: int(p["max_adjustments"]),
    conditions: strings(p["conditions"]),
    exclusions: strings(p["exclusions"]),
    competitorConditions: strings(p["competitor_conditions"]),
    claim: str(p["claim"]),
    notes: str(p["notes"]),
    sourceUrls: httpsUrls(p["source_urls"]),
    excludedRegions: strings(p["excluded_regions"]),
  };
}

export function parseLibrary(text: string): { version: string | null; policies: V1Policy[] } {
  const lib = JSON.parse(text) as { library_version?: unknown; policies?: unknown };
  const list = Array.isArray(lib.policies) ? (lib.policies as Record<string, unknown>[]) : [];
  return {
    version: str(lib.library_version),
    policies: list
      .map((p) => (p && typeof p === "object" ? toV1Policy(p) : null))
      .filter((p): p is V1Policy => p !== null)
      .sort((a, b) => a.merchant.localeCompare(b.merchant, "fr")),
  };
}

export const CA_V4 = parseLibrary(raw);
export const findPolicy = (id: string) => CA_V4.policies.find((p) => p.id === id) ?? null;

/** Recherche simple sur le nom de l'enseigne (sans accents ni casse). */
export const normalizeSearch = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export function searchPolicies(list: V1Policy[], q: string) {
  const n = normalizeSearch(q);
  return n ? list.filter((p) => normalizeSearch(p.merchant).includes(n)) : list;
}

import { isValidGtin } from "./product-identity";

/** Never repair a supplier barcode: preserve all packaging digits and reject malformed data. */
export function canonicalKnowledgeGtin(value: unknown): string | null {
  return typeof value === "string" && /[1-9]/.test(value) && isValidGtin(value) ? value.padStart(14, "0") : null;
}
export function knowledgeGtinVariants(value: unknown): string[] {
  const gtin = canonicalKnowledgeGtin(value);
  if (!gtin) return [];
  return [8, 12, 13, 14].map(n => gtin.slice(-n)).filter(v => canonicalKnowledgeGtin(v) === gtin);
}
export function sameKnowledgeGtin(a: unknown, b: unknown): boolean {
  const key = canonicalKnowledgeGtin(a);
  return key !== null && key === canonicalKnowledgeGtin(b);
}
export function canLearnShared(product: { origin: string; license: string | null }, evidence: unknown): boolean {
  const rights = (evidence && typeof evidence === "object" ? (evidence as Record<string, unknown>)["rights"] : null);
  return product.origin === "external_odbl" && product.license !== null && product.license.startsWith("ODbL-1.0") && rights !== "internal_only" && rights !== "rights_not_validated";
}
export type KnowledgeCursor = { updated_at: string; id: string };
export function readKnowledgeCursor(value: unknown): KnowledgeCursor | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v["updated_at"] !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(v["updated_at"]) || !Number.isFinite(Date.parse(v["updated_at"])) || typeof v["id"] !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v["id"])) return null;
  return { updated_at: v["updated_at"], id: v["id"] };
}
export function cursorFilter(cursor: KnowledgeCursor): string {
  return `updated_at.gt.${cursor.updated_at},and(updated_at.eq.${cursor.updated_at},id.gt.${cursor.id})`;
}
/** Reuse only a unique, fresh, exact item from the same source. Never resurrect a rejected match from old evidence. */
export function uniqueFreshItem<T extends { gtin: string; fetched_at: string; payload: unknown }>(rows: T[], gtin: string, now: number, maxAgeDays: number): T | null {
  const eligible = new Map<string,T>();
  for (const row of rows) {
    const at = Date.parse(row.fetched_at);
    const offer = (row.payload as { offer?: { upc?: unknown; itemId?: unknown } } | null)?.offer;
    if (!row.gtin.startsWith("item:") || !offer || offer.itemId !== row.gtin.slice(5) || !sameKnowledgeGtin(offer.upc, gtin) || !Number.isFinite(at) || at > now || now-at > maxAgeDays*86400000) continue;
    eligible.set(row.gtin,row);
  }
  return eligible.size === 1 ? [...eligible.values()][0]! : null;
}

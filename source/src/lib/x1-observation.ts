/** Fail closed: only a fresh, positive, same-merchant local observation can change an opportunity. */
export function usableOpportunityPrice(price: { price: number; localized: boolean; site: string | null; failedAt: string | null; observedAt: string } | null, domain: string | null | undefined, now: Date) {
  if (!price || !price.localized || !price.site || price.site !== domain || price.failedAt || !Number.isFinite(price.price) || price.price <= 0) return false;
  const age = now.getTime() - Date.parse(price.observedAt);
  return Number.isFinite(age) && age >= 0 && age <= 24 * 60 * 60 * 1000;
}
export function newestOpportunityEvidence(evidence: unknown) {
  if (!evidence || typeof evidence !== "object") return null;
  const e = evidence as { observed_at?: unknown; closed_observed_at?: unknown };
  const dates = [e.observed_at, e.closed_observed_at].filter((x): x is string => typeof x === "string" && Number.isFinite(Date.parse(x)));
  return dates.sort((a,b) => Date.parse(b)-Date.parse(a))[0] ?? null;
}

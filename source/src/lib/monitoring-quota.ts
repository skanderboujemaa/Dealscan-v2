/** RE-11: commercial assumptions, never a payment or entitlement authority. */
export const PROPOSED_MONITORING_PLANS = [
  { id: 'essential', monthlyCents: 299, activations: 30 },
  { id: 'plus', monthlyCents: 599, activations: 100 },
  { id: 'premium', monthlyCents: 999, activations: 200 },
] as const;
export type MonitoringCandidate = {
  id: string; label: string; paidCents: number; selectable: boolean; alreadyReserved: boolean;
};
export function previewSelection(candidates: MonitoringCandidate[], requested: string[], remaining: number) {
  if (!Number.isSafeInteger(remaining) || remaining < 0) throw new Error('invalid quota');
  const byId = new Map(candidates.map(c => [c.id, c]));
  if (byId.size !== candidates.length) throw new Error('duplicate candidates');
  const ids = [...new Set(requested)];
  const invalid = ids.filter(id => !byId.get(id)?.selectable && !byId.get(id)?.alreadyReserved);
  const newIds = ids.filter(id => byId.get(id)?.selectable && !byId.get(id)?.alreadyReserved);
  return { newIds, invalid, alreadyReserved: ids.filter(id => byId.get(id)?.alreadyReserved),
    required: newIds.length, remainingAfter: remaining - newIds.length,
    canConfirm: invalid.length === 0 && newIds.length > 0 && newIds.length <= remaining };
}
/** Transparent ordering only, not a prediction of refunds. No paid lookup. */
export function sortMonitoringCandidates(candidates: MonitoringCandidate[]) {
  return [...candidates].sort((a,b) => Number(b.selectable) - Number(a.selectable) || b.paidCents - a.paidCents || a.id.localeCompare(b.id));
}
/** CAD in integer microdollars to avoid early rounding of fractional cents. */
export function monitoringEconomics(priceCents: number, count: number, cycleCostMicros: number, otherMicros = 300_000, distributionBps = 1500) {
  if (![priceCents,count,cycleCostMicros,otherMicros,distributionBps].every(n=>Number.isSafeInteger(n)&&n>=0) || distributionBps>10000) throw new Error('invalid assumptions');
  const revenue = priceCents*10000;
  const surveillance = count*cycleCostMicros;
  const distribution = Math.ceil(revenue*distributionBps/10000);
  const contribution = revenue-surveillance-distribution-otherMicros;
  if (![revenue,surveillance,distribution,contribution].every(Number.isSafeInteger)) throw new Error('overflow');
  return { revenue, surveillance, distribution, contribution, margin: revenue ? contribution/revenue : null };
}

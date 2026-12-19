/** Transition safety: both preview modes keep legacy paid collection paths closed.
 * OCR and product identification have separate budgets; this is NOT a billing authority. */
export type MonitoringEnv = Record<string, string | undefined>;
export function paidPriceCollectionBlocked(env: MonitoringEnv): boolean {
  return env["DEALSCAN_MONITORING_PREVIEW"] === "1" || env["DEALSCAN_SELECTIVE_MONITORING"] === "1";
}

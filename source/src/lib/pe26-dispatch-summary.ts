/** Serializable, validated subset of the server-only pe23_cost_summary RPC. */
export type DispatchSummary = { provider: string; state: string; attempts: number; reserved: number; charged: number | null };
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
export function parseDispatchSummary(input: unknown): DispatchSummary[] | null {
  if (!Array.isArray(input)) return null;
  const rows: DispatchSummary[] = [];
  for (const row of input as unknown[]) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) return null;
    const r = row as Record<string, unknown>;
    const provider = r['provider'], state = r['state'], attempts = r['attempts'], reserved = r['reserved'], charged = r['charged'];
    if (typeof provider !== 'string' || !provider || typeof state !== 'string' || !state || !nonnegative(attempts) || !Number.isSafeInteger(attempts) || !nonnegative(reserved) || (charged !== null && !nonnegative(charged))) return null;
    rows.push({ provider, state, attempts, reserved, charged });
  }
  return rows;
}

/** Only known OCR counters cross the server serialization boundary. */
export function parseStoredOcrUsage(input: unknown): { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const r = input as Record<string, unknown>;
  const token = (v: unknown): number | null => nonnegative(v) && Number.isSafeInteger(v) ? v : null;
  const result = { inputTokens: token(r['inputTokens']), outputTokens: token(r['outputTokens']), totalTokens: token(r['totalTokens']) };
  return Object.values(result).some(v => v !== null) ? result : null;
}

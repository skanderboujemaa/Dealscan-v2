import type { Monitor } from "./watch-status";

/**
 * Home tab data (pure). Built only from the user's own rows, computed server-side.
 * A section that could not be read is null: it is shown as unavailable, never as zero.
 * A potential amount is never a received refund.
 */
export const RECENT_RECEIPTS = 3;
const PROCESSING = new Set(["pending_analysis", "analyzing"]);
const NEEDS_ACTION = new Set(["action_required", "needs_review", "duplicate", "failed"]);

export interface HomeReceiptRow {
  id: string;
  status: string;
  created_at: string;
  purchase_date: string | null;
  total_amount: number | string | null;
  currency: string | null;
  merchant: string | null;
}
export interface HomeWallet {
  potentialCents: number;
  toConfirmCents: number;
  eligibleCents: number;
  claimInProgressCents: number;
  receivedCents: number;
}

export interface HomeData {
  receipts: {
    total: number;
    processing: number;
    needsAction: number;
    recent: { id: string; status: string; merchant: string | null; date: string; totalCents: number | null; currency: string }[];
  } | null;
  potential: HomeWallet | null;
  monitoring: {
    watched: number;
    drops: number;
    identifying: number;
    suspended: number;
    problems: number;
    nextCheckAt: string | null;
  } | null;
}

const cents = (v: number | string | null) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100));

export function buildHome(input: {
  receipts: HomeReceiptRow[] | null;
  wallet: HomeWallet | null;
  monitors: { monitor: Monitor; nextCheckAt: string | null }[] | null;
  now?: Date;
}): HomeData {
  const now = (input.now ?? new Date()).toISOString();
  const r = input.receipts;
  const m = input.monitors;
  const count = (...kinds: Monitor[]) => (m ?? []).filter((x) => kinds.includes(x.monitor)).length;
  return {
    receipts: r && {
      total: r.length,
      processing: r.filter((x) => PROCESSING.has(x.status)).length,
      needsAction: r.filter((x) => NEEDS_ACTION.has(x.status)).length,
      recent: [...r]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, RECENT_RECEIPTS)
        .map((x) => ({ id: x.id, status: x.status, merchant: x.merchant, date: x.purchase_date ?? x.created_at.slice(0, 10), totalCents: cents(x.total_amount), currency: x.currency ?? "CAD" })),
    },
    potential: input.wallet && {
      potentialCents: input.wallet.potentialCents,
      toConfirmCents: input.wallet.toConfirmCents,
      eligibleCents: input.wallet.eligibleCents,
      claimInProgressCents: input.wallet.claimInProgressCents,
      receivedCents: input.wallet.receivedCents,
    },
    monitoring: m && {
      watched: count("active", "drop"),
      drops: count("drop"),
      identifying: count("identifying"),
      suspended: count("suspended_credits", "suspended_policy"),
      problems: count("refresh_failed", "source_unavailable"),
      // Only a check really scheduled in the future is announced.
      nextCheckAt: m.map((x) => x.nextCheckAt).filter((v): v is string => !!v && v > now).sort()[0] ?? null,
    },
  };
}

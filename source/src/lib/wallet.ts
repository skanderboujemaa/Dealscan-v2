/**
 * Wallet categories are mutually exclusive: each opportunity amount is counted in exactly one
 * bucket according to its status. A potential refund is never counted as received.
 */
export type OpportunityStatus =
  | "potential_to_confirm"
  | "eligible"
  | "claim_in_progress"
  | "refund_received"
  | "rejected"
  | "expired";

export interface WalletOpportunity {
  status: OpportunityStatus;
  /** Amount in cents, always computed server-side. */
  amountCents: number;
}

export interface WalletSummary {
  toConfirmCents: number;
  eligibleCents: number;
  claimInProgressCents: number;
  receivedCents: number;
  /** To confirm + eligible + in progress: what may still be recovered. */
  potentialCents: number;
  /** Withdrawals stay disabled until a licensed payment provider exists. */
  withdrawableCents: number;
}

export function computeWalletSummary(opps: readonly WalletOpportunity[]): WalletSummary {
  let toConfirm = 0;
  let eligible = 0;
  let inProgress = 0;
  let received = 0;
  for (const o of opps) {
    const a = Math.max(0, Math.round(o.amountCents));
    if (o.status === "potential_to_confirm") toConfirm += a;
    else if (o.status === "eligible") eligible += a;
    else if (o.status === "claim_in_progress") inProgress += a;
    else if (o.status === "refund_received") received += a;
  }
  return {
    toConfirmCents: toConfirm,
    eligibleCents: eligible,
    claimInProgressCents: inProgress,
    receivedCents: received,
    potentialCents: toConfirm + eligible + inProgress,
    withdrawableCents: 0,
  };
}

export function formatMoney(cents: number, currency = "CAD", locale = "fr-CA"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100);
}

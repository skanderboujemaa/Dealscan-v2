// Refund Engine + rapprochement Wallet : règles pures. Commission 2027 = 0 ; retraits désactivés.
import type { WalletOpportunity } from "./wallet";
export const COMMISSION_RATE = 0;
export type ClaimStatus = "eligible" | "prepared" | "sent" | "pending" | "accepted" | "refused" | "partially_received" | "fully_received";

const NEXT: Record<ClaimStatus, ClaimStatus[]> = {
  eligible: ["prepared"], prepared: ["sent"], sent: ["pending", "accepted", "refused"], pending: ["accepted", "refused"],
  accepted: [], refused: [], partially_received: [], fully_received: [],
};
/** Les statuts « reçu » ne s'atteignent que par un versement confirmé (applyPayment), jamais par simple acceptation. */
export function canTransition(from: ClaimStatus, to: ClaimStatus) { return NEXT[from].includes(to); }

const c = (n: number) => Math.round(n * 100);
/** Applique les versements confirmés (dédoublonnés par référence) ; le total reçu ne dépasse jamais le montant demandé. */
export function applyPayments(status: ClaimStatus, claimed: number, payments: { payment_ref: string; amount: number }[]) {
  const seen = new Map<string, number>();
  for (const p of payments) if (!seen.has(p.payment_ref)) seen.set(p.payment_ref, c(p.amount));
  const receivedCents = Math.min(c(claimed), [...seen.values()].reduce((a, b) => a + b, 0));
  if (receivedCents === 0) return { status, receivedCents };
  if (!["accepted", "partially_received", "fully_received", "pending", "sent"].includes(status)) return { status, receivedCents: 0 };
  return { status: (receivedCents >= c(claimed) ? "fully_received" : "partially_received") as ClaimStatus, receivedCents };
}

/** Rapprochement : seul le reçu confirmé devient « refund_received » (économie obtenue, versée par l'enseigne au client). */
export function claimToWallet(status: ClaimStatus, claimed: number, receivedCents: number): WalletOpportunity[] {
  const rest = Math.max(0, c(claimed) - receivedCents);
  const out: WalletOpportunity[] = [];
  if (receivedCents > 0) out.push({ status: "refund_received", amountCents: receivedCents });
  if (status === "eligible") out.push({ status: "eligible", amountCents: rest });
  else if (["prepared", "sent", "pending", "accepted", "partially_received"].includes(status)) out.push({ status: "claim_in_progress", amountCents: rest });
  else if (status === "refused") out.push({ status: "rejected", amountCents: rest });
  return out;
}

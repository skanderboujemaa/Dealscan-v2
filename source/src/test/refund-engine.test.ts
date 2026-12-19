import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { assessEligibility, verifyPrice, type Evidence } from "@/lib/price-verify";
import { applyPayments, canTransition, claimToWallet, COMMISSION_RATE, type ClaimStatus } from "@/lib/refund-engine";
import { computeWalletSummary } from "@/lib/wallet";
import type { PolicyData } from "@/lib/policy-schema";

const now = new Date("2026-12-12T12:00:00Z");
const ctx = { gtin: "0123", variant_key: "725g", seller: "walmart", zone_key: "store:03007", channel: "store", currency: "CAD", is_complete: true };
const ev: Evidence = { ...ctx, unit_price: 5, fetched_at: "2026-12-12T08:00:00Z", available: true, usage_rights: "internal_use_and_mutualization", kind: "verified" };
const policy = { id: "P", merchant: "W", country: "CA", currency: "CAD", version: 1, post_purchase: true, days: 30, start: "purchase",
  channels: ["store"], own_price: true, policy_status: "confirmed_scope", automatic_eligibility_enabled: true, exclusions: [], conditions: [] } as PolicyData;
const buyers = [{ paid: 7, qty: 2 }, { paid: 6, qty: 1 }, { paid: 7.5, qty: 3 }];

describe("Chaîne de bout en bout (scénario isolé, sans base)", () => {
  it("une vérification → décisions individuelles → demandes → versements → économies", () => {
    expect(verifyPrice(ev, ctx, now).passed).toBe(true); // vérifiée une seule fois pour tous
    const decisions = buyers.map((b) => assessEligibility(policy, { purchase_date: "2026-12-01", paid_unit_price: b.paid, quantity: b.qty,
      channel: "store", prior_refunds: 0, excluded: false, same_merchant: true }, 5, "2026-12-12"));
    expect(decisions.map((d) => d.amount)).toEqual([4, 1, 7.5]);
    let st: ClaimStatus = "eligible";
    for (const to of ["prepared", "sent", "accepted"] as ClaimStatus[]) { expect(canTransition(st, to)).toBe(true); st = to; }
    expect(claimToWallet(st, 4, 0)).toEqual([{ status: "claim_in_progress", amountCents: 400 }]); // acceptée ≠ reçue
    const partial = applyPayments(st, 4, [{ payment_ref: "A", amount: 1.5 }, { payment_ref: "A", amount: 1.5 }]); // relance dédoublonnée
    expect(partial).toEqual({ status: "partially_received", receivedCents: 150 });
    const full = applyPayments(partial.status, 4, [{ payment_ref: "A", amount: 1.5 }, { payment_ref: "B", amount: 2.5 }, { payment_ref: "B", amount: 2.5 }]);
    expect(full).toEqual({ status: "fully_received", receivedCents: 400 });
    const w = computeWalletSummary(claimToWallet(full.status, 4, full.receivedCents));
    expect(w.receivedCents).toBe(400); expect(w.potentialCents).toBe(0); expect(w.withdrawableCents).toBe(0);
    expect(COMMISSION_RATE).toBe(0);
  });
  it("refus, délai expiré, politique inconnue, remboursements antérieurs inconnus", () => {
    const b = { purchase_date: "2026-12-01", paid_unit_price: 7, quantity: 2, channel: "store", prior_refunds: 0 as number | null, excluded: false, same_merchant: true };
    expect(claimToWallet("refused", 4, 0)).toEqual([{ status: "rejected", amountCents: 400 }]);
    expect(computeWalletSummary(claimToWallet("refused", 4, 0)).potentialCents).toBe(0);
    expect(assessEligibility(policy, b, 5, "2027-01-05").status).toBe("not_eligible");
    expect(assessEligibility(null, b, 5, "2026-12-12").status).toBe("policy_unknown");
    const unk = assessEligibility(policy, { ...b, prior_refunds: null }, 5, "2026-12-12");
    expect(unk).toMatchObject({ status: "to_confirm", amount: 0 });
  });
  it("aucun reçu sans versement ; prix indicatif jamais vérifiable", () => {
    expect(canTransition("accepted", "fully_received")).toBe(false);
    expect(applyPayments("eligible", 4, [{ payment_ref: "X", amount: 4 }]).receivedCents).toBe(0);
    expect(verifyPrice({ ...ev, usage_rights: "internal_signal_only" }, ctx, now).passed).toBe(false);
    expect(readFileSync("src/lib/refund-engine.server.ts", "utf8")).not.toMatch(/from\("policies"\)\.(update|insert|upsert)/);
  });
});

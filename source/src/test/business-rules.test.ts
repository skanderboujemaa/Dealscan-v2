import { describe, expect, it } from "vitest";
import { computeWalletSummary } from "@/lib/wallet";
import { checkReceiptFile, receiptStoragePath, sha256Hex } from "@/lib/receipt-file";
import { validatePolicyLibrary } from "@/lib/policy-schema";

describe("Wallet", () => {
  it("never counts a potential refund as received", () => {
    const s = computeWalletSummary([
      { status: "potential_to_confirm", amountCents: 500 },
      { status: "eligible", amountCents: 300 },
      { status: "refund_received", amountCents: 200 },
    ]);
    expect(s.receivedCents).toBe(200);
    expect(s.potentialCents).toBe(800);
  });
  it("keeps withdrawals at zero without a payment provider", () => {
    expect(computeWalletSummary([{ status: "refund_received", amountCents: 999 }]).withdrawableCents).toBe(0);
  });
});

describe("Duplicate detection", () => {
  it("gives the same fingerprint and path to identical files", async () => {
    const a = new TextEncoder().encode("ticket walmart 123").buffer as ArrayBuffer;
    const b = new TextEncoder().encode("ticket walmart 123").buffer as ArrayBuffer;
    const c = new TextEncoder().encode("ticket walmart 124").buffer as ArrayBuffer;
    const [ha, hb, hc] = await Promise.all([sha256Hex(a), sha256Hex(b), sha256Hex(c)]);
    expect(ha).toBe(hb);
    expect(ha).not.toBe(hc);
    expect(receiptStoragePath("u1", ha, "image/png")).toBe(receiptStoragePath("u1", hb, "image/png"));
  });
  it("rejects unsupported or oversized files", () => {
    expect(checkReceiptFile("text/plain", 10).ok).toBe(false);
    expect(checkReceiptFile("image/jpeg", 20 * 1024 * 1024).ok).toBe(false);
    expect(checkReceiptFile("application/pdf", 1000).ok).toBe(true);
  });
});

describe("Policy import", () => {
  it("never enables automatic eligibility on import and reports invalid entries", () => {
    const r = validatePolicyLibrary({
      policies: [
        { id: "A", merchant: "X", country: "CA", currency: "CAD", version: 1, policy_status: "confirmed_scope", automatic_eligibility_enabled: true },
        { id: "B", merchant: "", country: "CA", currency: "CAD", version: 1, policy_status: "x" },
      ],
    });
    expect(r.valid).toHaveLength(1);
    expect(r.valid[0]?.automatic_eligibility_enabled).toBe(false);
    expect(r.errors[0]?.id).toBe("B");
  });
});

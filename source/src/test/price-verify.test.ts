import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { assessEligibility, potentialRefund, verifyPrice, type Evidence } from "@/lib/price-verify";
import type { PolicyData } from "@/lib/policy-schema";

const now = new Date("2026-12-12T12:00:00Z");
const ctx = { gtin: "0123", variant_key: "725g", seller: "walmart", zone_key: "store:03007", channel: "store", currency: "CAD", is_complete: true };
const ev: Evidence = { gtin: "0123", variant_key: "725g", seller: "walmart", zone_key: "store:03007", channel: "store", unit_price: 5, currency: "CAD",
  fetched_at: "2026-12-12T08:00:00Z", available: true, usage_rights: "internal_use_and_mutualization", kind: "verified" };
const policy = { id: "P", merchant: "Walmart", country: "CA", currency: "CAD", version: 1, post_purchase: true, days: 30, start: "purchase",
  channels: ["store"], own_price: true, policy_status: "confirmed_scope", automatic_eligibility_enabled: true, exclusions: [], conditions: [] } as PolicyData;
const buy = { purchase_date: "2026-12-01", paid_unit_price: 7, quantity: 2, channel: "store", prior_refunds: 0, excluded: false, same_merchant: true };

describe("Price Verify", () => {
  it("passes only when all ten checks pass", () => {
    expect(verifyPrice(ev, ctx, now).passed).toBe(true);
    for (const bad of [{ gtin: "999" }, { variant_key: "1kg" }, { seller: "x" }, { zone_key: "store:1" }, { channel: "online" }, { unit_price: null },
      { currency: "USD" }, { fetched_at: "2026-12-10T00:00:00Z" }, { available: null }, { usage_rights: "internal_signal_only" }])
      expect(verifyPrice({ ...ev, ...bad }, ctx, now).passed).toBe(false);
  });
  it("never verifies a ticket price nor an incomplete context", () => {
    expect(verifyPrice({ ...ev, kind: "paid" }, ctx, now).passed).toBe(false);
    expect(verifyPrice(ev, { ...ctx, is_complete: false }, now).passed).toBe(false);
  });
});

describe("Eligibility Engine", () => {
  it("computes (paid − verified) × qty − prior refunds, floored at 0", () => {
    expect(potentialRefund(7, 5, 2, 0)).toBe(4);
    expect(potentialRefund(7, 5, 2, 1.5)).toBe(2.5);
    expect(potentialRefund(7, 5, 2, 9)).toBe(0);
    expect(assessEligibility(policy, buy, 5, "2026-12-12")).toEqual({ status: "eligible", reasons: [], amount: 4 });
  });
  it("assumes no rule when a policy is missing or ambiguous", () => {
    expect(assessEligibility(null, buy, 5, "2026-12-12").status).toBe("policy_unknown");
    expect(assessEligibility({ ...policy, days: null }, buy, 5, "2026-12-12").status).toBe("policy_unknown");
  });
  it("applies window, channel, exclusions, promo scope and prior refunds", () => {
    expect(assessEligibility(policy, buy, 5, "2027-01-05").reasons).toContain("outside_window");
    expect(assessEligibility(policy, { ...buy, channel: "online" }, 5, "2026-12-12").reasons).toContain("channel_not_covered");
    expect(assessEligibility(policy, { ...buy, excluded: true }, 5, "2026-12-12").status).toBe("not_eligible");
    expect(assessEligibility(policy, { ...buy, same_merchant: false }, 5, "2026-12-12").reasons).toContain("competitor_price_not_covered");
    expect(assessEligibility(policy, { ...buy, prior_refunds: 4 }, 5, "2026-12-12").status).toBe("not_eligible");
    expect(assessEligibility(policy, { ...buy, quantity: null }, 5, "2026-12-12").status).toBe("to_confirm");
  });
  it("keeps imported policies (automatic eligibility off) at to_confirm, never writes Wallet", () => {
    const r = assessEligibility({ ...policy, automatic_eligibility_enabled: false, exclusions: ["Liquidation"] }, { ...buy, excluded: null }, 5, "2026-12-12");
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toEqual(["exclusions_unconfirmed", "automatic_eligibility_disabled"]);
    expect(readFileSync("src/lib/price-verify.server.ts", "utf8")).not.toMatch(/from\("(?:wallet|opportunities)/);
  });
});

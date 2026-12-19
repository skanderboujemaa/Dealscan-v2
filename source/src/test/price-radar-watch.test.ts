import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { computeWalletSummary } from "@/lib/wallet";
import { shouldSignal } from "@/lib/price-database";

describe("Radar / Watch boundaries", () => {
  it("an expired or inactive purchase cannot generate a signal", () => {
    const observation = { price_context_id: "a", identity_confirmed: true, observed_on: "2026-12-12", unit_price: 8, currency: "CAD" };
    const watch = { price_context_id: "a", identity_confirmed: true, purchase_date: "2026-12-01", watch_until: "2026-12-11", paid_unit_price: 10, status: "watching" };
    expect(shouldSignal(watch, observation, true, "CAD")).toBe(false);
    expect(shouldSignal({ ...watch, status: "expired", watch_until: "2026-12-31" }, observation, true, "CAD")).toBe(false);
  });
  it("Radar signals have no path into Wallet, including potential amounts", () => {
    const sql = readFileSync("docs/price-radar-watch.sql", "utf8");
    expect(sql).not.toMatch(/insert\s+into\s+(?:public\.)?(?:wallet|opportunities)\b/i);
    const walletPage = readFileSync("src/routes/wallet.tsx", "utf8");
    expect(walletPage).not.toMatch(/price_signals|price_observations|price_watches/);
    expect(computeWalletSummary([]).potentialCents).toBe(0);
    expect(computeWalletSummary([]).receivedCents).toBe(0);
  });
});

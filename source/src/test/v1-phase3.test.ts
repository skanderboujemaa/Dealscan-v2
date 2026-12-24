// Phase 3 V1 : relevé de prix SIMULÉ (local), opportunité « à confirmer en magasin », notifications FR/EN.
// Aucun réseau, aucune base réelle : magasin et base sont simulés en mémoire.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { policySchema, type PolicyData } from "@/lib/policy-schema";
import { buildLocalSeedSql } from "@/lib/v1/local-seed";
import {
  notificationKeys,
  toV1Notification,
  V1_NOTIFICATION_KINDS,
  visibleReasons,
} from "@/lib/v1/notifications-v1";
import type { PriceReadingStore, WatchRow } from "@/lib/v1/price-reading.server";
import { runDailyPriceReading } from "@/lib/v1/price-reading.server";
import { simulatePriceReading } from "@/lib/v1/prices-v1.server";
import type { V1Db } from "@/lib/v1/receipts-v1.server";
import {
  isSimulatedPrice,
  SIMULATED_PRICE_PROVIDER,
  simulatedPriceProvider,
} from "@/lib/v1/simulated-price-provider";
import { en } from "@/locales/en";
import { fr } from "@/locales/fr";

const lib = JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"));
const BESTBUY: PolicyData = policySchema.parse({
  ...lib.policies.find((p: { id: string }) => p.id === "DPL-CA-BESTBUY"),
  automatic_eligibility_enabled: false,
});
const NOW = new Date("2027-01-10T15:00:00Z");
const LOCAL_ENV = {
  DEALSCAN_V1_SIMULATION: "true",
  SUPABASE_URL: "http://127.0.0.1:54321",
  NODE_ENV: "development",
};

function memoryStore(watches: WatchRow[]) {
  const done = new Set<string>();
  const saved: { watchId: string; status: string; potentialCents: number; reasons: string[] }[] =
    [];
  const store: PriceReadingStore = {
    async reserve(_p, sku, _e, day) {
      if (done.has(`${sku}:${day}`)) return { status: "already_today" };
      done.add(`${sku}:${day}`);
      return { status: "reserved", id: `${sku}:${day}` };
    },
    async settle(_id, _c, r) {
      return r ? "read" : "failed";
    },
    async readingId(_p, sku, day) {
      return `reading:${sku}:${day}`;
    },
    async activeWatches() {
      return watches;
    },
    async saveOpportunity(o) {
      saved.push(o);
      return "saved";
    },
  };
  return { store, saved };
}
const watch = (over: Partial<WatchRow> = {}): WatchRow => ({
  watchId: "w1",
  userId: "u1",
  purchaseDate: "2027-01-07",
  paidUnitCents: 49999,
  quantity: 1,
  channel: "store",
  priorRefundsCents: null,
  policy: BESTBUY,
  opportunityStatus: null,
  opportunityPotentialCents: null,
  ...over,
});

describe("simulated price provider", () => {
  it("returns an online reading sold by the store, at no reported cost", async () => {
    const p = simulatedPriceProvider({ "99000001": 44999 }, NOW);
    expect(p.key).toBe(SIMULATED_PRICE_PROVIDER);
    const run = await p.read(["99000001", "12345"], p.estimateCents(2));
    expect(run.reportedCostCents).toBe(0);
    expect(run.readings).toEqual([
      expect.objectContaining({
        kind: "online_price_observed",
        sku: "99000001",
        priceCents: 44999,
        currency: "CAD",
        soldByMerchant: true,
        available: true,
        source: expect.objectContaining({ provider: SIMULATED_PRICE_PROVIDER, url: null }),
      }),
    ]);
    expect(run.rejected).toEqual([{ sku: "12345", reason: "no_simulated_price" }]);
  });

  it("accepts only whole cents within bounds", () => {
    expect(isSimulatedPrice(44999)).toBe(true);
    for (const v of [0, -1, 1.5, 10_000_001, Number.NaN, "100"])
      expect(isSimulatedPrice(v)).toBe(false);
  });
});

describe("simulated reading → opportunity, never eligible", () => {
  it("a lower online price gives a 'to confirm in store' opportunity", async () => {
    const m = memoryStore([watch()]);
    const r = await runDailyPriceReading(
      m.store,
      simulatedPriceProvider({ "99000001": 44999 }, NOW),
      { merchantId: "m", skus: ["99000001"], now: NOW },
    );
    expect(r).toMatchObject({ day: "2027-01-10", read: 1, opportunities: 1 });
    expect(m.saved).toHaveLength(1);
    expect(m.saved[0]!).toMatchObject({ status: "to_confirm", potentialCents: 5000 });
    expect(m.saved[0]!.reasons).toContain("online_price_to_confirm_in_store");
    expect(m.saved[0]!.status).not.toBe("eligible");
  });

  it("a higher or equal price, or a second reading the same day, creates nothing", async () => {
    const m = memoryStore([watch()]);
    const p = simulatedPriceProvider({ "99000001": 49999 }, NOW);
    await runDailyPriceReading(m.store, p, { merchantId: "m", skus: ["99000001"], now: NOW });
    expect(m.saved).toEqual([]);
    const again = await runDailyPriceReading(
      m.store,
      simulatedPriceProvider({ "99000001": 100 }, NOW),
      { merchantId: "m", skus: ["99000001"], now: NOW },
    );
    expect(again).toMatchObject({ alreadyToday: 1, read: 0, opportunities: 0 });
  });

  it("never replaces a claim in progress or a received refund", async () => {
    for (const s of ["claim_in_progress", "refund_received", "rejected"]) {
      const m = memoryStore([watch({ opportunityStatus: s })]);
      await runDailyPriceReading(m.store, simulatedPriceProvider({ "99000001": 100 }, NOW), {
        merchantId: "m",
        skus: ["99000001"],
        now: NOW,
      });
      expect(m.saved).toEqual([]);
    }
  });
});

describe("simulatePriceReading (server) refuses outside a local database", () => {
  const untouchable = new Proxy({} as V1Db, {
    get() {
      throw new Error("database must not be touched");
    },
  });
  const input = { itemId: "00000000-0000-4000-8000-000000000001", priceCents: 100, dayOffset: 0 };

  it("refuses without the flag, in production or on a remote database", async () => {
    for (const env of [
      { ...LOCAL_ENV, DEALSCAN_V1_SIMULATION: "false" },
      { ...LOCAL_ENV, NODE_ENV: "production" },
      { ...LOCAL_ENV, SUPABASE_URL: "https://abc.supabase.co" },
      { ...LOCAL_ENV, VITE_SUPABASE_URL: "https://abc.supabase.co" },
    ])
      expect(await simulatePriceReading(untouchable, "u", input, env, NOW)).toEqual({
        status: "simulation_disabled",
      });
  });

  it("rejects an invalid price or day offset before reading anything", async () => {
    for (const bad of [
      { ...input, priceCents: 0 },
      { ...input, priceCents: 12.5 },
      { ...input, dayOffset: -1 },
      { ...input, dayOffset: 91 },
    ])
      expect(await simulatePriceReading(untouchable, "u", bad, LOCAL_ENV, NOW)).toEqual({
        status: "invalid",
      });
  });
});

describe("V1 notifications: codes translated, nothing raw", () => {
  const row = {
    id: "n1",
    kind: "opportunity",
    params: { potentialCents: 5000, source: "online_price_observed" },
    receipt_id: null,
    read_at: null,
    created_at: "2027-01-10T15:00:00Z",
    watches: { receipt_items: { receipt_id: "r1", raw_description: "TELEVISEUR 55PO" } },
  };

  it("keeps known codes and valid numbers only", () => {
    expect(toV1Notification(row)).toEqual({
      id: "n1",
      kind: "opportunity",
      potentialCents: 5000,
      source: "online_price_observed",
      receiptId: "r1",
      opportunityId: null,
      item: "TELEVISEUR 55PO",
      // Phase 7 : champs Price Protect, vides pour une opportunité.
      protectEventId: null,
      brand: null,
      // Phase 8 : nombre d'articles surveillés d'un « ticket prêt », vide ici.
      watched: null,
      read: false,
      createdAt: "2027-01-10T15:00:00Z",
    });
    expect(toV1Notification({ ...row, kind: "payment_received" })).toBeNull();
    expect(
      toV1Notification({ ...row, params: { potentialCents: "5000", source: "<b>x</b>" } }),
    ).toMatchObject({ potentialCents: null, source: null });
    expect(toV1Notification({ ...row, params: { potentialCents: -1 } })).toMatchObject({
      potentialCents: null,
    });
  });

  it("every kind has a title and a text in French and English", () => {
    const n = toV1Notification(row)!;
    for (const kind of V1_NOTIFICATION_KINDS) {
      const k = notificationKeys({ ...n, kind });
      for (const key of [k.title, k.body]) {
        expect(fr[key]).toBeTruthy();
        expect((en as Record<string, string>)[key]).toBeTruthy();
      }
    }
    expect(notificationKeys({ ...n, item: null }).body).toBe("v1.notif.opportunity.bodyShort");
  });

  it("an opportunity always says to confirm in store, never that money was received", () => {
    for (const key of [
      "v1.notif.opportunity.title",
      "v1.notif.opportunity.body",
      "v1.notif.opportunity.bodyShort",
      "v1.opportunity.confirm",
    ] as const) {
      expect(fr[key]).toMatch(/magasin/i);
      expect(en[key]).toMatch(/store/i);
      expect(fr[key]).not.toMatch(/\b(reçu|versé|garanti)/i);
      expect(en[key]).not.toMatch(/\b(received|paid|guaranteed)\b/i);
    }
    expect(fr["v1.opportunity.confirm"]).toMatch(/n'est pas un remboursement/);
    expect(en["v1.opportunity.confirm"]).toMatch(/not a refund/);
  });

  it("shows known reasons only, without repeating 'confirm in store'", () => {
    expect(
      visibleReasons(["online_price_to_confirm_in_store", "seller_unconfirmed", "<script>"]),
    ).toEqual(["reason.seller_unconfirmed"]);
  });
});

describe("local seed opens the simulated provider only", () => {
  const sql = buildLocalSeedSql(lib);
  it("adds the simulated budget row, enabled, within the hard caps", () => {
    expect(sql).toMatch(
      /INSERT INTO public\.price_provider_budget \(provider, enabled, cap_cents, max_products\)\s+VALUES \('simulated_local', true, 1000, 20\);/,
    );
    expect(sql).not.toMatch(/'apify_bestbuy_ca'/);
    expect(sql).not.toMatch(/UPDATE public\.price_provider_budget/);
  });
});

describe("wiring: simulation UI and server stay gated", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("the test tools render once, at the bottom, only when the server confirms local simulation", () => {
    const detail = read("src/components/v1/receipts-v1.tsx");
    expect(detail).toMatch(/\{mode\.simulation \? \(\s*<SimulationTools/);
    expect(detail.match(/<SimulationTools/g)).toHaveLength(1);
    expect(detail).not.toMatch(/SimulatePriceForm/);
    // En bas de page : après le bouton de suppression.
    expect(detail.indexOf("<SimulationTools")).toBeGreaterThan(detail.indexOf('t("v1.delete")'));
    expect(read("src/components/v1/price-v1.tsx")).toMatch(
      /<details\s+data-testid="v1-test-tools"/,
    );
  });
  it("the server checks the local gate before touching the database", () => {
    const s = read("src/lib/v1/prices-v1.server.ts");
    expect(s.indexOf("v1SimulationRefusal(env)")).toBeGreaterThan(0);
    expect(s.indexOf("v1SimulationRefusal(env)")).toBeLessThan(s.indexOf("admin\n"));
  });
  it("notification writes go through the server, scoped to the user", () => {
    const s = read("src/lib/v1/prices-v1.functions.ts");
    expect(s).toMatch(/\.eq\("user_id", context\.userId\)\s*\.is\("read_at", null\)/);
  });
});

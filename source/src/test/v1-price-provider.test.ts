// Fournisseur de prix V1 : réponses Apify SIMULÉES uniquement. Aucun appel réel, aucune dépense.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { policySchema, type PolicyData } from "@/lib/policy-schema";
import {
  ACTORS,
  APIFY_PROVIDER_KEY,
  apifyBestBuyProvider,
  estimateRunCents,
  type FetchLike,
} from "@/lib/v1/apify-bestbuy";
import {
  assessOnlineReading,
  moneyToCents,
  planSkus,
  PRICE_TEST_BUDGET_CENTS,
  PRICE_TEST_MAX_PRODUCTS,
  PriceProviderError,
  type OnlinePriceReading,
  type PriceProvider,
} from "@/lib/v1/price-provider";
import {
  runDailyPriceReading,
  type PriceReadingStore,
  type ReserveOutcome,
  type WatchRow,
} from "@/lib/v1/price-reading.server";

const FAKE_TOKEN = "apify_api_FAKE_TEST_TOKEN";
const env = (extra: Record<string, string> = {}) => ({
  DEALSCAN_PRICE_PROVIDER_ENABLED: "true",
  APIFY_TOKEN: FAKE_TOKEN,
  ...extra,
});
const lib = JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"));
const BESTBUY: PolicyData = policySchema.parse(
  lib.policies.find((p: { id: string }) => p.id === "DPL-CA-BESTBUY"),
);

type Call = {
  url: string;
  init: { method: string; headers: Record<string, string>; body?: string };
};
/** Faux Apify : lancement → (attente) → jeu de données. */
function fakeApify(
  opts: {
    items?: unknown;
    status?: string;
    usageUsd?: number;
    httpStatus?: number;
    pending?: number;
  } = {},
) {
  const calls: Call[] = [];
  let pending = opts.pending ?? 0;
  const res = (body: unknown, status = 200) => ({
    ok: status < 400,
    status,
    json: async () => body,
  });
  const run = () => ({
    data: {
      id: "run123",
      status: pending-- > 0 ? "RUNNING" : (opts.status ?? "SUCCEEDED"),
      defaultDatasetId: "ds456",
      usageTotalUsd: opts.usageUsd ?? 0.003,
    },
  });
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (opts.httpStatus) return res({ error: { type: "x" } }, opts.httpStatus);
    if (url.includes("/datasets/")) return res(opts.items ?? []);
    return res(run());
  };
  return { fetchImpl, calls };
}
const item = (sku: string, extra: Record<string, unknown> = {}) => ({
  sku,
  url: `https://www.bestbuy.ca/en-ca/product/x/${sku}`,
  salePrice: 399.99,
  regularPrice: 499.99,
  sellerName: "Best Buy",
  isAvailable: true,
  ...extra,
});

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(() => {
    throw new Error("REAL NETWORK CALL FORBIDDEN");
  }) as never;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("hard limits and pure rules", () => {
  it("10 $ and 20 products, one reading per product per day", () => {
    expect(PRICE_TEST_BUDGET_CENTS).toBe(1000);
    expect(PRICE_TEST_MAX_PRODUCTS).toBe(20);
    const many = Array.from({ length: 25 }, (_, i) => String(10000000 + i));
    const p = planSkus([...many, "10000000", "abc", ""]);
    expect(p.skus).toHaveLength(20);
    expect(p.skippedOverLimit).toHaveLength(5);
  });
  it("money parsing: doubtful formats are refused", () => {
    expect(moneyToCents(399.99)).toBe(39999);
    expect(moneyToCents("$1,299.99")).toBe(129999);
    expect(moneyToCents("1 299,99 $")).toBe(129999);
    expect(moneyToCents("CAD 49.00")).toBe(4900);
    for (const bad of ["", "gratuit", "12.345.678,9x", -5, 0, Number.NaN, null, undefined, "1,2,3"])
      expect(moneyToCents(bad)).toBeNull();
  });
  it("estimate is deliberately higher than the listed price", () => {
    for (const a of Object.values(ACTORS))
      expect(estimateRunCents(20)).toBeGreaterThan(20 * a.listCentsPerResult * 6);
    expect(estimateRunCents(0)).toBe(0);
  });
});

describe("provider stays closed without explicit opening (no call)", () => {
  it.each([
    [{ DEALSCAN_PRICE_PROVIDER_ENABLED: "false", APIFY_TOKEN: FAKE_TOKEN }, "disabled"],
    [{ DEALSCAN_PRICE_PROVIDER_ENABLED: "true", APIFY_TOKEN: "" }, "missing_token"],
    [
      {
        DEALSCAN_PRICE_PROVIDER_ENABLED: "true",
        APIFY_TOKEN: FAKE_TOKEN,
        DEALSCAN_APIFY_ACTOR: "someone~random-actor",
      },
      "rejected",
    ],
  ])("%j → %s", (e, kind) => {
    const f = fakeApify();
    expect(() => apifyBestBuyProvider(e, f.fetchImpl)).toThrow(PriceProviderError);
    try {
      apifyBestBuyProvider(e, f.fetchImpl);
    } catch (err) {
      expect((err as PriceProviderError).kind).toBe(kind);
    }
    expect(f.calls).toHaveLength(0);
  });
});

describe("Apify adapter (simulated responses)", () => {
  it("one run with the SKU list, the hard charge cap and the token only in the header", async () => {
    const f = fakeApify({ items: [item("16547212")] });
    const p = apifyBestBuyProvider(env(), f.fetchImpl, {
      now: () => new Date("2026-12-20T15:00:00Z"),
    });
    const run = await p.read(["16547212", "16547212"], 6);
    expect(f.calls).toHaveLength(2);
    const start = f.calls[0]!;
    expect(start.init.method).toBe("POST");
    expect(start.url).toMatch(
      /^https:\/\/api\.apify\.com\/v2\/acts\/yugenox~bestbuy-canada-scraper\/runs\?/,
    );
    const qs = new URL(start.url).searchParams;
    expect(qs.get("maxItems")).toBe("1");
    expect(qs.get("maxTotalChargeUsd")).toBe("0.06");
    expect(start.init.headers["Authorization"]).toBe(`Bearer ${FAKE_TOKEN}`);
    expect(start.url).not.toContain(FAKE_TOKEN);
    expect(start.init.body).not.toContain(FAKE_TOKEN);
    expect(JSON.parse(start.init.body!)).toEqual({ skus: ["16547212"] });
    expect(f.calls[1]!.url).toBe(
      "https://api.apify.com/v2/datasets/ds456/items?clean=true&format=json",
    );
    expect(run.runId).toBe("run123");
    expect(run.reportedCostCents).toBe(1);
    expect(run.readings).toEqual([
      {
        kind: "online_price_observed",
        currency: "CAD",
        observedAt: "2026-12-20T15:00:00.000Z",
        sku: "16547212",
        priceCents: 39999,
        regularPriceCents: 49999,
        province: null,
        soldByMerchant: true,
        available: true,
        source: {
          provider: APIFY_PROVIDER_KEY,
          actor: "yugenox~bestbuy-canada-scraper",
          runId: "run123",
          url: "https://www.bestbuy.ca/en-ca/product/x/16547212",
        },
      },
    ]);
  });
  it("waits for a running run, at most a few polls", async () => {
    const f = fakeApify({ items: [item("11111111")], pending: 2 });
    const run = await apifyBestBuyProvider(env(), f.fetchImpl).read(["11111111"], 6);
    expect(run.readings).toHaveLength(1);
    expect(f.calls.filter((c) => c.url.includes("/actor-runs/"))).toHaveLength(2);
  });
  it("doubt means rejection, never a guess", async () => {
    const f = fakeApify({
      items: [
        item("10000001", { sellerName: "Marketplace Seller Inc." }),
        item("10000002", { regularPrice: 100 }),
        item("10000003", { currency: "USD" }),
        item("10000004", { url: "https://www.bestbuy.com/site/x" }),
        item("10000005", { salePrice: "gratuit", price: undefined }),
        { url: "https://www.bestbuy.ca/x", salePrice: 10 },
        item("10000006", { error: "Product not found" }),
        item("99999999"),
        item("10000007"),
        item("10000007", { salePrice: 1 }),
        "garbage",
      ],
    });
    const run = await apifyBestBuyProvider(env(), f.fetchImpl).read(
      [
        "10000001",
        "10000002",
        "10000003",
        "10000004",
        "10000005",
        "10000006",
        "10000007",
        "10000008",
      ],
      20,
    );
    expect(run.readings.map((r) => [r.sku, r.soldByMerchant, r.priceCents])).toEqual([
      ["10000001", false, 39999],
      ["10000007", true, 39999],
    ]);
    expect(run.rejected).toEqual(
      expect.arrayContaining([
        { sku: "10000002", reason: "inconsistent_prices" },
        { sku: "10000003", reason: "currency_not_cad" },
        { sku: "10000004", reason: "not_bestbuy_ca" },
        { sku: "10000005", reason: "missing_price" },
        { sku: null, reason: "missing_sku" },
        { sku: "10000006", reason: "provider_item_error" },
        { sku: "99999999", reason: "sku_not_requested" },
        { sku: "10000007", reason: "duplicate_sku" },
        { sku: null, reason: "invalid_item" },
        { sku: "10000008", reason: "no_result" },
      ]),
    );
  });
  it("HTTP and run failures are classified; a failed run keeps its reported cost", async () => {
    await expect(
      apifyBestBuyProvider(env(), fakeApify({ httpStatus: 402 }).fetchImpl).read(["12345678"], 6),
    ).rejects.toMatchObject({ kind: "payment" });
    await expect(
      apifyBestBuyProvider(env(), fakeApify({ httpStatus: 401 }).fetchImpl).read(["12345678"], 6),
    ).rejects.toMatchObject({ kind: "rejected" });
    await expect(
      apifyBestBuyProvider(env(), fakeApify({ httpStatus: 429 }).fetchImpl).read(["12345678"], 6),
    ).rejects.toMatchObject({ kind: "rate_limit" });
    await expect(
      apifyBestBuyProvider(env(), fakeApify({ status: "FAILED", usageUsd: 0.02 }).fetchImpl).read(
        ["12345678"],
        6,
      ),
    ).rejects.toMatchObject({ kind: "server", reportedCostCents: 2 });
    const net: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(apifyBestBuyProvider(env(), net).read(["12345678"], 6)).rejects.toMatchObject({
      kind: "network",
    });
  });
  it("no SKU → no call", async () => {
    const f = fakeApify();
    expect((await apifyBestBuyProvider(env(), f.fetchImpl).read(["abc"], 6)).readings).toEqual([]);
    expect(f.calls).toHaveLength(0);
  });
});

const reading = (over: Partial<OnlinePriceReading> = {}): OnlinePriceReading => ({
  kind: "online_price_observed",
  sku: "16547212",
  priceCents: 39999,
  regularPriceCents: 49999,
  currency: "CAD",
  province: null,
  soldByMerchant: true,
  available: true,
  observedAt: "2026-12-20T15:00:00.000Z",
  source: { provider: APIFY_PROVIDER_KEY, actor: "a", runId: "r", url: null },
  ...over,
});
const watch = {
  purchaseDate: "2026-12-10",
  paidUnitCents: 49999,
  quantity: 1,
  channel: "store" as const,
  priorRefundsCents: null,
};

describe("eligibility from an online reading stays prudent (Best Buy CA V4)", () => {
  it("a lower online price → « à confirmer en magasin », never eligible, indicative amount", () => {
    const a = assessOnlineReading(BESTBUY, watch, reading(), "2026-12-20");
    expect(a.status).toBe("to_confirm");
    expect(a.reasons).toContain("online_price_to_confirm_in_store");
    expect(a.potentialCents).toBe(10000);
  });
  it("even with every fact known it is never eligible", () => {
    const a = assessOnlineReading(
      { ...BESTBUY, automatic_eligibility_enabled: true, conditions: [], exclusions: [] },
      { ...watch, priorRefundsCents: 0 },
      reading(),
      "2026-12-20",
    );
    expect(a.status).toBe("to_confirm");
  });
  it("unknown seller or availability adds reasons; marketplace is not usable", () => {
    expect(
      assessOnlineReading(
        BESTBUY,
        watch,
        reading({ soldByMerchant: null, available: null }),
        "2026-12-20",
      ).reasons,
    ).toEqual(expect.arrayContaining(["seller_unconfirmed", "availability_unconfirmed"]));
    expect(
      assessOnlineReading(BESTBUY, watch, reading({ soldByMerchant: false }), "2026-12-20").status,
    ).toBe("not_usable");
  });
  it("no drop, outside the window or unknown policy → no opportunity", () => {
    expect(
      assessOnlineReading(BESTBUY, watch, reading({ priceCents: 49999 }), "2026-12-20").status,
    ).toBe("not_eligible");
    expect(assessOnlineReading(BESTBUY, watch, reading(), "2027-02-20").status).toBe(
      "not_eligible",
    );
    expect(assessOnlineReading(null, watch, reading(), "2026-12-20").status).toBe("policy_unknown");
  });
});

/** Faux stockage : reproduit les règles de la base (budget, 1 par jour, 20 produits). */
function fakeStore(
  opts: {
    enabled?: boolean;
    capCents?: number;
    spentCents?: number;
    maxProducts?: number;
    watches?: WatchRow[];
    already?: string[];
  } = {},
) {
  const st = {
    enabled: opts.enabled ?? true,
    cap: opts.capCents ?? 1000,
    spent: opts.spentCents ?? 0,
    max: opts.maxProducts ?? 20,
  };
  const res = new Map<string, { sku: string; est: number; status: string; charged?: number }>();
  const products = new Set<string>(opts.already ?? []);
  const readings = new Map<string, string>();
  const saved: { watchId: string; status: string; potentialCents: number }[] = [];
  let n = 0;
  const store: PriceReadingStore = {
    async reserve(_p, sku, est): Promise<ReserveOutcome> {
      if (!st.enabled) return { status: "disabled" };
      if ((opts.already ?? []).includes(sku)) return { status: "already_today" };
      if (!products.has(sku) && products.size >= st.max) return { status: "product_limit" };
      const open = [...res.values()]
        .filter((r) => r.status === "reserved")
        .reduce((s, r) => s + r.est, 0);
      if (st.spent + open + est > st.cap) {
        st.enabled = false;
        return { status: "budget_exhausted" };
      }
      products.add(sku);
      const id = `res${++n}`;
      res.set(id, { sku, est, status: "reserved" });
      return { status: "reserved", id };
    },
    async settle(id, reported, r) {
      const x = res.get(id)!;
      const charge = Math.max(x.est, reported ?? 0);
      st.spent += charge;
      if (st.spent >= st.cap) st.enabled = false;
      x.status = r ? "read" : "failed";
      x.charged = charge;
      if (r) readings.set(r.sku, `reading-${r.sku}`);
      return r ? "read" : "failed";
    },
    async readingId(_p, sku) {
      return readings.get(sku) ?? null;
    },
    async activeWatches(_m, sku) {
      return (opts.watches ?? []).filter((w) => w.watchId.startsWith(sku));
    },
    async saveOpportunity(o) {
      saved.push(o);
      return "saved";
    },
  };
  return { store, st, res, saved };
}
function fakeProvider(
  readings: OnlinePriceReading[],
  opts: { fail?: PriceProviderError & { reportedCostCents?: number }; reported?: number } = {},
) {
  const calls: { skus: readonly string[]; max: number }[] = [];
  const provider: PriceProvider = {
    key: APIFY_PROVIDER_KEY,
    merchantDomain: "bestbuy.ca",
    estimateCents: estimateRunCents,
    async read(skus, max) {
      calls.push({ skus, max });
      if (opts.fail) throw opts.fail;
      return {
        readings: readings.filter((r) => skus.includes(r.sku)),
        rejected: [],
        reportedCostCents: opts.reported ?? 1,
        runId: "r",
      };
    },
  };
  return { provider, calls };
}
const w = (watchId: string, over: Partial<WatchRow> = {}): WatchRow => ({
  ...watch,
  watchId,
  userId: "u1",
  policy: BESTBUY,
  opportunityStatus: null,
  opportunityPotentialCents: null,
  ...over,
});
const NOW = new Date("2026-12-20T15:00:00Z");

describe("daily run: reserve before paying, one run, settle, assess", () => {
  it("reads once, charges the estimate, opens « à confirmer » opportunities", async () => {
    const s = fakeStore({ watches: [w("16547212-a"), w("16547212-b", { paidUnitCents: 39999 })] });
    const p = fakeProvider([reading()]);
    const r = await runDailyPriceReading(s.store, p.provider, {
      merchantId: "m",
      skus: ["16547212", "22222222"],
      now: NOW,
    });
    expect(p.calls).toEqual([{ skus: ["16547212", "22222222"], max: 8 }]);
    expect(r).toMatchObject({
      day: "2026-12-20",
      reserved: 2,
      read: 1,
      failed: 1,
      opportunities: 1,
      stopped: null,
    });
    expect(s.saved).toEqual([
      expect.objectContaining({
        watchId: "16547212-a",
        status: "to_confirm",
        potentialCents: 10000,
      }),
    ]);
    expect(s.st.spent).toBe(8);
  });
  it("the provider is not called when the budget is closed or exhausted", async () => {
    const closed = fakeStore({ enabled: false });
    const p1 = fakeProvider([reading()]);
    expect(
      (
        await runDailyPriceReading(closed.store, p1.provider, {
          merchantId: "m",
          skus: ["16547212"],
          now: NOW,
        })
      ).stopped,
    ).toBe("disabled");
    expect(p1.calls).toHaveLength(0);
    const full = fakeStore({ spentCents: 995 });
    const p2 = fakeProvider([reading()]);
    expect(
      (
        await runDailyPriceReading(full.store, p2.provider, {
          merchantId: "m",
          skus: ["16547212"],
          now: NOW,
        })
      ).stopped,
    ).toBe("budget_exhausted");
    expect(p2.calls).toHaveLength(0);
    expect(full.st.enabled).toBe(false);
  });
  it("never more than 20 products, never twice a day", async () => {
    const skus = Array.from({ length: 25 }, (_, i) => String(30000000 + i));
    const s = fakeStore({ already: ["30000000"] });
    const p = fakeProvider([]);
    const r = await runDailyPriceReading(s.store, p.provider, { merchantId: "m", skus, now: NOW });
    expect(r).toMatchObject({ planned: 20, skippedOverLimit: 5, alreadyToday: 1, reserved: 19 });
    expect(p.calls[0]!.skus).toHaveLength(19);
  });
  it("stops automatically at 10 $ over successive days", async () => {
    const s = fakeStore();
    const p = fakeProvider([], { reported: 0 });
    const skus = Array.from({ length: 20 }, (_, i) => String(40000000 + i));
    let days = 0;
    for (let d = 1; d <= 60 && s.st.enabled; d++, days++) {
      s.res.clear();
      await runDailyPriceReading(s.store, p.provider, {
        merchantId: "m",
        skus,
        now: new Date(Date.UTC(2027, 0, d, 15)),
      });
    }
    expect(s.st.spent).toBeLessThanOrEqual(1000);
    expect(s.st.enabled).toBe(false);
    expect(days).toBeLessThan(60);
  });
  it("a provider failure settles every reservation as failed and still counts the cost", async () => {
    const fail = Object.assign(new PriceProviderError("server", "x"), { reportedCostCents: 30 });
    const s = fakeStore();
    const r = await runDailyPriceReading(s.store, fakeProvider([], { fail }).provider, {
      merchantId: "m",
      skus: ["16547212", "22222222"],
      now: NOW,
    });
    expect(r).toMatchObject({ read: 0, failed: 2, stopped: "provider_server" });
    expect(s.st.spent).toBe(30);
  });
  it("a claim in progress or a received refund is never overwritten; a better known drop is kept", async () => {
    const s = fakeStore({
      watches: [
        w("16547212-a", { opportunityStatus: "claim_in_progress" }),
        w("16547212-b", { opportunityStatus: "refund_received" }),
        w("16547212-c", { opportunityStatus: "to_confirm", opportunityPotentialCents: 20000 }),
        w("16547212-d", { opportunityStatus: "to_confirm", opportunityPotentialCents: 5000 }),
        w("16547212-e", { policy: null }),
      ],
    });
    await runDailyPriceReading(s.store, fakeProvider([reading()]).provider, {
      merchantId: "m",
      skus: ["16547212"],
      now: NOW,
    });
    expect(s.saved.map((x) => x.watchId)).toEqual(["16547212-d"]);
  });
  it("no real network call happened in this file", () => {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

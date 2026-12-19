import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FREQUENCY,
  HARD_MAX_PER_DAY,
  SLOT_MS,
  dueCycle,
  frequencyConfig,
  nextReadingAt,
  planReadings,
  purchaseStoreOnly,
  readingsPerDay,
  type WatchToPlan,
} from "@/lib/monitoring-frequency";
import { nextDue } from "@/lib/pe363-intelligence";
import { MemoryQueue } from "@/lib/price-queue";
import { planDailyCollections, runCollectionPass } from "@/lib/price-collection.server";

const H = 3_600_000;
const D = 24 * H;
// 07:00 in Montréal (EST): the daily window opened at 06:00 = 11:00 UTC.
const NOW = Date.parse("2026-12-19T12:00:00Z");
const DAY_START = Date.parse("2026-12-19T11:00:00Z");
const far = NOW + 30 * D;
const facts = (over: Partial<{ deadline: number | null; buyers: number | null; priceChanges: number | null }> = {}) => ({ now: NOW, deadline: far, buyers: 1, priceChanges: 0, ...over });

describe("Readings per day", () => {
  it("is one a day by default, and unknown facts never raise it", () => {
    expect(readingsPerDay(facts())).toEqual({ perDay: 1, reasons: ["default"] });
    expect(readingsPerDay(facts({ deadline: null, buyers: null, priceChanges: null }))).toEqual({ perDay: 1, reasons: ["default"] });
  });

  it("raises it for a close deadline, and to the ceiling on the last day", () => {
    expect(readingsPerDay(facts({ deadline: NOW + 3 * D }))).toEqual({ perDay: 3, reasons: ["deadline_close"] });
    expect(readingsPerDay(facts({ deadline: NOW + 4 * D })).perDay).toBe(1);
    expect(readingsPerDay(facts({ deadline: NOW + 20 * H }))).toEqual({ perDay: 6, reasons: ["deadline_last_day"] });
  });

  it("raises it for a heavily bought product and for a variable source", () => {
    expect(readingsPerDay(facts({ buyers: 5 }))).toEqual({ perDay: 2, reasons: ["heavily_bought"] });
    expect(readingsPerDay(facts({ buyers: 4 })).perDay).toBe(1);
    expect(readingsPerDay(facts({ priceChanges: 3 }))).toEqual({ perDay: 3, reasons: ["variable_source"] });
    expect(readingsPerDay(facts({ priceChanges: 2 })).perDay).toBe(1);
  });

  it("keeps the highest justified level when several apply, never above 6", () => {
    const d = readingsPerDay(facts({ buyers: 50, priceChanges: 9, deadline: NOW + 2 * D }));
    expect(d.perDay).toBe(3);
    expect(d.reasons).toEqual(["deadline_close", "heavily_bought", "variable_source"]);
    const greedy = frequencyConfig({ max_per_day: 6, default_per_day: 6, variable_per_day: 12 });
    expect(readingsPerDay(facts({ priceChanges: 99 }), greedy).perDay).toBeLessThanOrEqual(HARD_MAX_PER_DAY);
  });

  it("stops at the deadline", () => {
    expect(readingsPerDay(facts({ deadline: NOW }))).toEqual({ perDay: 0, reasons: ["expired"] });
    expect(nextReadingAt(NOW, 0, NOW)).toBeNull();
    expect(dueCycle(NOW, 0, null)).toBeNull();
  });
});

describe("Frequency settings", () => {
  it("defaults to 1 a day with a ceiling of 6", () => {
    expect(frequencyConfig(undefined)).toEqual(DEFAULT_FREQUENCY);
    expect(DEFAULT_FREQUENCY.default_per_day).toBe(1);
    expect(DEFAULT_FREQUENCY.max_per_day).toBe(6);
  });

  it("can lower the ceiling but never raise it above 6, and rejects invalid values", () => {
    expect(frequencyConfig({ max_per_day: 7 }).max_per_day).toBe(6);
    expect(frequencyConfig({ max_per_day: 0 }).max_per_day).toBe(6);
    expect(frequencyConfig({ max_per_day: "6" }).max_per_day).toBe(6);
    const low = frequencyConfig({ max_per_day: 2 });
    expect(low.deadline_per_day).toBe(2);
    expect(readingsPerDay(facts({ deadline: NOW + 10 * H }), low).perDay).toBe(2);
    // 4 or 5 a day do not fit the 4-hour grid: the next lower grid frequency is used.
    expect(readingsPerDay(facts({ deadline: NOW + 10 * H }), frequencyConfig({ max_per_day: 4 })).perDay).toBe(3);
  });

  it("matches the defaults stored by migration 0034", () => {
    const sql = readFileSync(resolve(__dirname, "../../drizzle/migrations/0034_monitoring_frequency.sql"), "utf8");
    for (const [k, v] of Object.entries(DEFAULT_FREQUENCY)) expect(sql, k).toContain(`'${k}', ${v}`);
    expect(sql).toMatch(/BETWEEN 1 AND 6/);
    expect(readFileSync(resolve(__dirname, "../../scripts/monitoring-frequency/rollback.sql"), "utf8")).toMatch(/DELETE FROM public.engine_controls WHERE engine_key = 'monitoring_frequency'/);
  });
});

describe("Reading slots", () => {
  const cyclesOverDay = (perDay: 1 | 2 | 3 | 6, deadline: number | null = null) => {
    const seen = new Set<string>();
    for (let t = DAY_START; t < DAY_START + D; t += 10 * 60_000) {
      const c = dueCycle(t, perDay, deadline);
      if (c) seen.add(c);
    }
    return [...seen];
  };

  it("plans exactly n readings a day, the first one on the daily cycle key", () => {
    expect(cyclesOverDay(1)).toEqual(["2026-12-19"]);
    expect(cyclesOverDay(2)).toEqual(["2026-12-19", "2026-12-19#3"]);
    expect(cyclesOverDay(3)).toEqual(["2026-12-19", "2026-12-19#2", "2026-12-19#4"]);
    expect(cyclesOverDay(6)).toHaveLength(6);
  });

  it("gives the next reading on the grid, never sooner than 4 hours apart", () => {
    expect(nextReadingAt(NOW, 1, null)).toBe(DAY_START + D);
    expect(nextReadingAt(NOW, 3, null)).toBe(DAY_START + 2 * SLOT_MS);
    expect(nextReadingAt(NOW, 6, null)).toBe(DAY_START + SLOT_MS);
    expect(SLOT_MS).toBe(4 * H);
  });

  it("plans nothing at or after the deadline", () => {
    expect(cyclesOverDay(6, DAY_START + 9 * H)).toEqual(["2026-12-19", "2026-12-19#1", "2026-12-19#2"]);
    expect(nextReadingAt(NOW, 1, NOW + 2 * H)).toBeNull();
  });

  it("never plans the same slot twice when the frequency changes during the day", () => {
    const seen: string[] = [];
    for (let t = DAY_START; t < DAY_START + D; t += 10 * 60_000) {
      const perDay = t < DAY_START + 12 * H ? 1 : 6;
      const c = dueCycle(t, perDay, null);
      if (c && !seen.includes(c)) seen.push(c);
    }
    expect(seen).toEqual(["2026-12-19", "2026-12-19#3", "2026-12-19#4", "2026-12-19#5"]);
  });
});

describe("Purchase store only", () => {
  const p = { merchantId: "walmart", store: "03007" };
  it("watches only the merchant and the store of the purchase", () => {
    expect(purchaseStoreOnly(p, { key: "a", merchantId: "walmart", scope: "local", store: "3007" })).toBeNull();
    expect(purchaseStoreOnly(p, { key: "b", merchantId: "walmart", scope: "local", store: "1061" })).toBe("other_store");
    expect(purchaseStoreOnly(p, { key: "c", merchantId: "bestbuy", scope: "national", store: null })).toBe("other_merchant");
    expect(purchaseStoreOnly({ merchantId: "walmart", store: null }, { key: "d", merchantId: "walmart", scope: "local", store: "3007" })).toBe("store_unknown");
    expect(purchaseStoreOnly(p, { key: "e", merchantId: "walmart", scope: "national", store: null })).toBeNull();
  });
});

describe("Planning readings", () => {
  const ctx = (key: string, store = "3007") => ({ key, merchantId: "walmart", scope: "local" as const, store });
  const watch = (id: string, over: Partial<WatchToPlan> = {}): WatchToPlan => ({ watchId: id, purchase: { merchantId: "walmart", store: "03007" }, context: ctx("ctx-a"), deadline: far, priceChanges: 0, ...over });

  it("shares one reading per context and counts its buyers", () => {
    const few = planReadings([watch("w1"), watch("w2")], DAY_START + 60_000);
    expect(few.due).toEqual([{ cycle: "2026-12-19", contextKey: "ctx-a", perDay: 1, reasons: ["default"], watchIds: ["w1", "w2"] }]);
    const many = planReadings(["w1", "w2", "w3", "w4", "w5"].map((id) => watch(id)), DAY_START + 3 * SLOT_MS + 60_000);
    expect(many.due[0]).toMatchObject({ cycle: "2026-12-19#3", perDay: 2, reasons: ["heavily_bought"] });
  });

  it("refuses a watch outside the purchase store and plans nothing for it", () => {
    const r = planReadings([watch("w1", { context: ctx("ctx-b", "1061") }), watch("w2", { context: { key: "ctx-c", merchantId: "costco", scope: "national", store: null } })], DAY_START + 60_000);
    expect(r.due).toEqual([]);
    expect(r.refused).toEqual([{ watchId: "w1", reason: "other_store" }, { watchId: "w2", reason: "other_merchant" }]);
  });

  it("fills a synthetic queue over a day with n tasks per context, at most 6, and no provider call", () => {
    const q = new MemoryQueue({ walmart: { concurrency: 1, credits: 100 } }, () => NOW);
    const watches = [
      watch("calm", { context: ctx("ctx-calm") }),
      watch("variable", { context: ctx("ctx-var"), priceChanges: 4 }),
      watch("deadline", { context: ctx("ctx-dl"), deadline: DAY_START + 20 * H }),
    ];
    for (let t = DAY_START; t < DAY_START + D; t += 10 * 60_000) {
      const { due } = planReadings(watches, t);
      q.plan(due.map((r) => ({ cycle: r.cycle, collectionKey: r.contextKey, provider: "walmart", gtin: "0", store: "3007", itemId: "synthetic", cost: 1 })));
    }
    const count = (k: string) => q.tasks.filter((x) => x.collectionKey === k).length;
    expect(count("ctx-calm")).toBe(1);
    expect(count("ctx-var")).toBe(3);
    expect(count("ctx-dl")).toBe(5); // 6 slots, the last one falls after the deadline
    expect(Math.max(count("ctx-calm"), count("ctx-var"), count("ctx-dl"))).toBeLessThanOrEqual(HARD_MAX_PER_DAY);
    expect(q.calls).toBe(0);
  });
});

describe("Shadow cadence (PE-363) follows the same rule", () => {
  it("is daily by default, 8 h for a variable source, 4 h on the last day, never shorter", () => {
    expect(nextDue(NOW, far, "normal", 30 * D)).toBe(NOW + D);
    expect(nextDue(NOW, far, "low", 30 * D)).toBe(NOW + D);
    expect(nextDue(NOW, far, "high", 30 * D)).toBe(NOW + 8 * H);
    expect(nextDue(NOW, NOW + 20 * H, "normal", 30 * D)).toBe(NOW + 4 * H);
    expect(nextDue(NOW, far, "high", H)).toBe(NOW + 4 * H);
  });
  it("never goes past the deadline and stops when expired", () => {
    expect(nextDue(NOW, NOW + H, "high", 30 * D)).toBe(NOW + H);
    expect(nextDue(NOW, NOW, "normal", D)).toBeNull();
  });
});

describe("Safety", () => {
  it("keeps the collection worker paused: no database or provider access without explicit approval", async () => {
    const untouchable = new Proxy({}, { get: () => { throw new Error("database touched"); } }) as never;
    const pass = await runCollectionPass(untouchable, { DEALSCAN_PE23_PLAN_ENABLED: "1", DEALSCAN_PE23_COLLECTION_ENABLED: "1" }, [], "test");
    expect(pass).toMatchObject({ done: 0, credits: 0 });
    const saved = process.env["DEALSCAN_PE23_PLAN_ENABLED"];
    delete process.env["DEALSCAN_PE23_PLAN_ENABLED"];
    await expect(planDailyCollections(untouchable, [], new Date(NOW))).resolves.toEqual({ status: "disabled", pending: 0 });
    if (saved !== undefined) process.env["DEALSCAN_PE23_PLAN_ENABLED"] = saved;
  });
  it("the frequency rule does no I/O", () => {
    const src = readFileSync(resolve(__dirname, "../lib/monitoring-frequency.ts"), "utf8");
    expect(src).not.toMatch(/fetch\(|supabase|process\.env|\.rpc\(/);
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validatePolicyLibrary, type PolicyData } from "@/lib/policy-schema";
import { assessEligibility, type Purchase } from "@/lib/price-verify";
import { assessOnlineDrop } from "@/lib/refund-opportunity";
import { applySpecialRules, elapsedDays, type PurchaseFacts } from "@/lib/special-rules";

// Real CA V4 records (imported with automatic eligibility off) and clearly synthetic policies for the "eligible" path.
const library = validatePolicyLibrary(
  JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8")),
);
const v4 = (id: string) => {
  const p = library.valid.find((x) => x.id === id);
  if (!p) throw Error(`missing ${id}`);
  return p;
};
const synthetic = (extra: Partial<PolicyData> = {}): PolicyData => ({
  id: "SYN-TEST",
  merchant: "Synthetic retailer",
  country: "CA",
  currency: "CAD",
  version: 1,
  post_purchase: true,
  days: 30,
  start: "purchase",
  channels: ["store"],
  own_price: true,
  competitor_price: false,
  policy_status: "confirmed_scope",
  automatic_eligibility_enabled: true,
  exclusions: [],
  conditions: [],
  ...extra,
});
/** Purchase on 2026-12-01; `day` is the number of days elapsed at the verified reading. */
const on = (day: number) => {
  const d = new Date("2026-12-01T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + day);
  return d.toISOString().slice(0, 10);
};
const buy = (facts: PurchaseFacts = {}, extra: Partial<Purchase> = {}): Purchase => ({
  purchase_date: "2026-12-01",
  paid_unit_price: 10,
  quantity: 1,
  channel: "store",
  prior_refunds: 0,
  excluded: false,
  same_merchant: true,
  facts,
  ...extra,
});
const run = (
  p: PolicyData,
  day: number,
  facts: PurchaseFacts = {},
  extra: Partial<Purchase> = {},
) => assessEligibility(p, buy(facts, extra), 8, on(day));
const known: PurchaseFacts = {
  prior_adjustments: 0,
  member: false,
  electronics: false,
  sale_purchase: false,
  region: "ON",
};

describe("CA V4 library is readable by the engine", () => {
  it("loads all 43 policies", () => {
    expect(library.errors).toEqual([]);
    expect(library.valid).toHaveLength(43);
  });
  it("counts days between purchase and reading", () => {
    expect(elapsedDays("2026-12-01", "2026-12-31")).toBe(30);
    expect(elapsedDays("2026-12-01", "2026-12-01")).toBe(0);
  });
});

describe("policy status: only confirmed_scope can become eligible", () => {
  it("confirmed_scope with every condition verifiable is eligible", () => {
    expect(run(synthetic(), 5, known)).toEqual({ status: "eligible", reasons: [], amount: 2 });
  });
  it("confirmed_with_review stays to confirm", () => {
    const r = run(synthetic({ policy_status: "confirmed_with_review" }), 5, known);
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toContain("policy_needs_review");
  });
  it("an unknown status stays to confirm", () => {
    expect(run(synthetic({ policy_status: "draft" }), 5, known).status).toBe("to_confirm");
  });
  it("no real CA V4 record is ever eligible as imported, whatever the facts", () => {
    const facts: PurchaseFacts[] = [
      {},
      known,
      { prior_adjustments: 0, member: true, electronics: true, sale_purchase: true, region: "QC" },
    ];
    for (const p of library.valid)
      for (const f of facts)
        for (const day of [1, 7, 14, 30, 60, 200])
          expect(run(p, day, f).status, `${p.id} day ${day}`).not.toBe("eligible");
  });
  it("even with automatic eligibility forced on, only confirmed_scope records can be eligible", () => {
    for (const p of library.valid)
      for (const day of [1, 7, 13]) {
        const r = run(
          { ...p, automatic_eligibility_enabled: true, conditions: [], exclusions: [] },
          day,
          known,
        );
        if (r.status === "eligible") expect(p.policy_status, p.id).toBe("confirmed_scope");
      }
  });
});

describe("unknown or ambiguous rule", () => {
  it("an unrecognized policy field gives to confirm, never eligible", () => {
    const r = run({ ...synthetic(), loyalty_tier_days: 90 } as PolicyData, 5, known);
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toContain("unknown_rule");
  });
  it("internal metadata fields (prefixed _) are not rules", () => {
    expect(run({ ...synthetic(), _merchant_id: "x" } as PolicyData, 5, known).status).toBe(
      "eligible",
    );
  });
  it("a missing start date is unknown (Visions Electronics)", () => {
    expect(run(v4("DPL-CA-VISIONSELECTRONICS"), 5, { ...known, member: true }).status).toBe(
      "policy_unknown",
    );
  });
});

describe("number of adjustments (max_adjustments)", () => {
  const one = synthetic({ max_adjustments: 1 });
  it("no adjustment yet: allowed", () => expect(run(one, 5, known).status).toBe("eligible"));
  it("limit reached: not eligible", () => {
    const r = run(one, 5, { ...known, prior_adjustments: 1 });
    expect(r.status).toBe("not_eligible");
    expect(r.reasons).toContain("max_adjustments_reached");
  });
  it("above the limit: not eligible", () =>
    expect(run(one, 5, { ...known, prior_adjustments: 2 }).status).toBe("not_eligible"));
  it("count unknown: to confirm, never eligible", () => {
    const r = run(one, 5, { ...known, prior_adjustments: null });
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toContain("adjustment_count_unknown");
  });
  it("invalid count is treated as unknown", () => {
    expect(run(one, 5, { ...known, prior_adjustments: -1 }).reasons).toContain(
      "adjustment_count_unknown",
    );
    expect(run(one, 5, { ...known, prior_adjustments: 0.5 }).reasons).toContain(
      "adjustment_count_unknown",
    );
  });
  it("Decathlon (real, 1 adjustment): second adjustment refused", () => {
    expect(run(v4("DPL-CA-DECATHLON"), 5, { ...known, prior_adjustments: 1 }).reasons).toContain(
      "max_adjustments_reached",
    );
    expect(run(v4("DPL-CA-DECATHLON"), 5, known).status).toBe("to_confirm");
  });
  it("a policy without limit ignores the count", () => {
    expect(run(synthetic(), 5, { ...known, prior_adjustments: 5 }).status).toBe("eligible");
  });
});

describe("member window (Best Buy: 30 days, members 60 days)", () => {
  const bestBuy = v4("DPL-CA-BESTBUY");
  const syn = synthetic({ member_days: 60 });
  it("within the base window, membership does not matter", () => {
    expect(run(syn, 20, { ...known, member: null }).status).toBe("eligible");
  });
  it("day 45, member: covered", () =>
    expect(run(syn, 45, { ...known, member: true }).status).toBe("eligible"));
  it("day 45, not a member: outside window", () => {
    expect(run(syn, 45, known).reasons).toContain("outside_window");
  });
  it("day 45, membership unknown: to confirm", () => {
    const r = run(syn, 45, { ...known, member: null });
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toEqual(["member_status_unknown"]);
  });
  it("day 60 is the last member day; day 61 is outside", () => {
    expect(run(syn, 60, { ...known, member: true }).status).toBe("eligible");
    expect(run(syn, 61, { ...known, member: true }).reasons).toContain("outside_window");
    expect(run(syn, 61, { ...known, member: null }).reasons).toContain("outside_window");
  });
  it("real Best Buy record: member at day 45 stays to confirm (conditions, automatic eligibility off)", () => {
    const r = run(bestBuy, 45, { ...known, member: true });
    expect(r.status).toBe("to_confirm");
    expect(run(bestBuy, 45, known).status).toBe("not_eligible");
  });
});

describe("electronics window (Staples: 30 days, electronics 14 days)", () => {
  const syn = synthetic({ electronics_days: 14 });
  it("real Staples record starts at receipt of goods: unknown start, never eligible", () => {
    expect(run(v4("DPL-CA-STAPLES"), 5, { ...known, electronics: true }).status).toBe(
      "policy_unknown",
    );
  });
  it("electronics within 14 days: covered (day 14 included)", () => {
    expect(run(syn, 14, { ...known, electronics: true }).status).toBe("eligible");
  });
  it("electronics at day 20: outside window", () => {
    expect(run(syn, 20, { ...known, electronics: true }).reasons).toContain("outside_window");
  });
  it("not electronics at day 20: base window applies", () =>
    expect(run(syn, 20, known).status).toBe("eligible"));
  it("category unknown at day 20: to confirm", () => {
    const r = run(syn, 20, { ...known, electronics: null });
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toEqual(["electronics_unknown"]);
  });
  it("category unknown at day 10: does not change the answer", () => {
    expect(run(syn, 10, { ...known, electronics: null }).status).toBe("eligible");
  });
});

describe("sale purchase window (Due West: 14 days, sale purchase 10 days)", () => {
  const syn = synthetic({ sale_purchase_days: 10 });
  it("bought on sale, day 12: outside window", () => {
    expect(run(syn, 12, { ...known, sale_purchase: true }).reasons).toContain("outside_window");
  });
  it("bought on sale, day 10: covered", () =>
    expect(run(syn, 10, { ...known, sale_purchase: true }).status).toBe("eligible"));
  it("full price, day 12: covered", () => expect(run(syn, 12, known).status).toBe("eligible"));
  it("unknown, day 12: to confirm", () => {
    expect(run(syn, 12, { ...known, sale_purchase: null }).reasons).toEqual([
      "sale_purchase_unknown",
    ]);
  });
  it("real Due West record: channels unknown, so never eligible; its special rules stay to confirm", () => {
    const dueWest = v4("DPL-CA-DUEWEST");
    expect(run(dueWest, 5, known).status).toBe("policy_unknown");
    const r = applySpecialRules(
      dueWest,
      { ...known, sale_purchase: null },
      true,
      "2026-12-01",
      on(12),
    );
    expect(r.blockers).toEqual([]);
    expect(r.pending).toEqual(
      expect.arrayContaining(["sale_purchase_unknown", "policy_needs_review"]),
    );
    expect(
      applySpecialRules(dueWest, { ...known, sale_purchase: true }, true, "2026-12-01", on(12))
        .blockers,
    ).toContain("outside_window");
  });
});

describe("conflicting special windows", () => {
  const syn = synthetic({ member_days: 60, electronics_days: 14 });
  it("member and electronics both apply with different windows: to confirm", () => {
    const r = run(syn, 10, { ...known, member: true, electronics: true });
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toContain("special_windows_conflict");
  });
  it("beyond the longest window, the conflict is outside the window", () => {
    expect(run(syn, 70, { ...known, member: true, electronics: true }).status).toBe("not_eligible");
  });
});

describe("excluded regions (Lee: Quebec excluded, online channel)", () => {
  const lee = v4("DPL-CA-LEE");
  const online = { channel: "online" };
  it("purchase in Quebec: not eligible", () => {
    const r = run(lee, 5, { ...known, region: "QC" }, online);
    expect(r.status).toBe("not_eligible");
    expect(r.reasons).toContain("region_excluded");
  });
  it("region code is case-insensitive", () =>
    expect(run(lee, 5, { ...known, region: " qc " }, online).reasons).toContain("region_excluded"));
  it("purchase in Ontario: no region reason, still to confirm (conditions, automatic eligibility off)", () => {
    const r = run(lee, 5, { ...known, region: "ON" }, online);
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).not.toContain("region_excluded");
    expect(r.reasons).not.toContain("region_unknown");
  });
  it("region unknown: to confirm", () => {
    expect(run(lee, 5, { ...known, region: null }, online).reasons).toContain("region_unknown");
    expect(run(lee, 5, { ...known, region: "" }, online).reasons).toContain("region_unknown");
  });
  it("synthetic policy excluding QC: Ontario purchase can be eligible", () => {
    expect(run(synthetic({ excluded_regions: ["QC"] }), 5, known).status).toBe("eligible");
  });
  it("an online drop in Quebec opens no opportunity; unknown region keeps it to confirm", () => {
    const drop = {
      purchase_date: "2026-12-01",
      paid_unit_price: 10,
      quantity: 1,
      channel: "online",
      prior_refunds: 0,
      price: 8,
      observed_on: on(5),
      localized: true,
      same_merchant: true,
    };
    expect(assessOnlineDrop(lee, { ...drop, facts: { ...known, region: "QC" } }).open).toBe(false);
    const open = assessOnlineDrop(lee, drop);
    expect(open.open).toBe(true);
    expect(open.reasons).toEqual(
      expect.arrayContaining(["region_unknown", "adjustment_count_unknown"]),
    );
  });
});

describe("separate competitor guarantee (Linen Chest: own price 30 days, competitors 1 year)", () => {
  const linen = v4("DPL-CA-LINENCHEST");
  const competitor = { same_merchant: false };
  it("competitor price at day 200: inside the guarantee, to confirm", () => {
    const r = run(linen, 200, known, competitor);
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toEqual(
      expect.arrayContaining([
        "competitor_conditions_to_present",
        "competitor_bonus_not_computed",
        "policy_needs_review",
      ]),
    );
    expect(r.reasons).not.toContain("outside_window");
  });
  it("competitor price at day 366: outside the guarantee", () => {
    expect(run(linen, 366, known, competitor).reasons).toContain("outside_window");
  });
  it("own price uses 30 days, never the competitor year", () => {
    expect(run(linen, 31, known).reasons).toContain("outside_window");
    expect(run(linen, 200, known).reasons).toContain("outside_window");
    expect(run(linen, 30, known).reasons).not.toContain("outside_window");
  });
  it("the single own-price adjustment does not limit the competitor guarantee", () => {
    expect(run(linen, 5, { ...known, prior_adjustments: 1 }).reasons).toContain(
      "max_adjustments_reached",
    );
    expect(run(linen, 5, { ...known, prior_adjustments: 1 }, competitor).reasons).not.toContain(
      "max_adjustments_reached",
    );
  });
  it("the competitor bonus is never added to the amount", () => {
    const r = applySpecialRules(linen, known, false, "2026-12-01", on(10));
    expect(r.pending).toContain("competitor_bonus_not_computed");
  });
  it("an unknown competitor window is to confirm", () => {
    const syn = synthetic({
      competitor_price: true,
      competitor_days: 365,
      competitor_window: "rolling_custom",
    });
    expect(run(syn, 10, known, competitor).reasons).toContain("competitor_window_unknown");
  });
  it("competitor conditions without a competitor delay: to confirm, never the own-price delay", () => {
    const syn = synthetic({
      competitor_price: true,
      competitor_conditions: ["Concurrent autorisé"],
    });
    const r = run(syn, 10, known, competitor);
    expect(r.status).toBe("to_confirm");
    expect(r.reasons).toContain("competitor_window_unknown");
  });
  it("without a separate guarantee, competitor prices use the base window (Best Buy)", () => {
    expect(
      applySpecialRules(v4("DPL-CA-BESTBUY"), known, false, "2026-12-01", on(31)).blockers,
    ).toContain("outside_window");
  });
});

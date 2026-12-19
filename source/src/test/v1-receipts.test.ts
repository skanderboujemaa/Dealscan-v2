// Phase V1-2 : tickets (règles pures et mode). Aucune base, aucun réseau.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { policySchema, type PolicyData } from "@/lib/policy-schema";
import { appMode, dataModel } from "@/lib/v1/app-mode";
import {
  isV1ReceiptType,
  matchMerchant,
  planReceipt,
  simulatedBestBuyReceipt,
  simulatedReading,
  watchWindow,
  type MerchantRow,
} from "@/lib/v1/receipt-v1";
import { normalizeReceipt } from "@/lib/receipt-engine";
import { LOCAL_MERCHANT } from "@/lib/v1/local-seed";

const lib = JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"));
const BB: PolicyData = policySchema.parse(
  lib.policies.find((p: { id: string }) => p.id === "DPL-CA-BESTBUY"),
);
const merchants: MerchantRow[] = [
  { id: "m-bb", name: LOCAL_MERCHANT.name, aliases: [...LOCAL_MERCHANT.aliases] },
];
const policies = new Map([["m-bb", { id: "p-bb", data: BB }]]);
const TODAY = "2027-01-10";

describe("app mode", () => {
  it("legacy unless DEALSCAN_DATA_MODEL=v1; simulation only in v1, locally", () => {
    expect(dataModel({})).toBe("legacy");
    expect(dataModel({ DEALSCAN_DATA_MODEL: "V1" })).toBe("legacy");
    const local = {
      DEALSCAN_DATA_MODEL: "v1",
      DEALSCAN_V1_SIMULATION: "true",
      SUPABASE_URL: "http://127.0.0.1:54321",
    };
    expect(appMode(local)).toEqual({ dataModel: "v1", simulation: true });
    expect(appMode({ ...local, SUPABASE_URL: "https://x.supabase.co" })).toEqual({
      dataModel: "v1",
      simulation: false,
    });
    expect(appMode({ ...local, DEALSCAN_DATA_MODEL: "" })).toEqual({
      dataModel: "legacy",
      simulation: false,
    });
  });
  it("V1 refuses HEIC (not in the V1 schema)", () => {
    expect(isV1ReceiptType("image/png")).toBe(true);
    expect(isV1ReceiptType("image/heic")).toBe(false);
  });
});

describe("simulated Best Buy receipt (fictitious)", () => {
  it("is valid, balanced, Canadian and bought 3 days ago, with fictitious SKUs", () => {
    const { normalized } = simulatedReading(TODAY);
    expect(normalized.reconciliation.status).toBe("balanced");
    expect(normalized.purchase).toMatchObject({ date: "2027-01-07", currency: "CAD" });
    expect(normalized.merchant.country).toBe("CA");
    expect(normalized.rawText).toContain("FICTIF");
    for (const l of simulatedBestBuyReceipt(TODAY).lines)
      if (l.sku) expect(l.sku).toMatch(/^9900\d{4}$/);
  });
});

describe("store recognised by exact name or alias only", () => {
  it.each(["BEST BUY", "Best Buy", "best-buy", "BESTBUY.CA", "Best Buy Canada Ltd"])(
    "%s → Best Buy",
    (n) => expect(matchMerchant(n, merchants)?.id).toBe("m-bb"),
  );
  it.each(["BEST BUY MOBILE", "BEST BUYS", "BESTBY", "", null])("%s → not recognised", (n) =>
    expect(matchMerchant(n, merchants)).toBeNull(),
  );
  it("two stores with the same alias = doubt = not recognised", () => {
    expect(
      matchMerchant("BEST BUY", [...merchants, { id: "m2", name: "Other", aliases: ["BEST BUY"] }]),
    ).toBeNull();
  });
});

describe("watch window from CA V4 (Best Buy: 30 days, 60 for members)", () => {
  it("membership unknown → watched until 60 days, flagged « to confirm »", () => {
    expect(watchWindow(BB, "2027-01-07", null)).toEqual({
      deadline: "2027-03-08",
      baseDays: 30,
      baseDeadline: "2027-02-06",
      memberDays: 60,
      memberDeadline: "2027-03-08",
      reasons: ["member_status_unknown"],
    });
  });
  it("member → 60 days; not a member → 30 days", () => {
    expect(watchWindow(BB, "2027-01-07", true).deadline).toBe("2027-03-08");
    expect(watchWindow(BB, "2027-01-07", false)).toMatchObject({
      deadline: "2027-02-06",
      reasons: [],
    });
  });
  it("unknown date, unknown policy or ambiguous window → null (shown as unknown)", () => {
    expect(watchWindow(BB, null, null)).toMatchObject({
      deadline: null,
      reasons: ["purchase_date_unknown"],
    });
    expect(watchWindow(null, "2027-01-07", null)).toMatchObject({
      deadline: null,
      reasons: ["policy_unknown"],
    });
    expect(watchWindow({ ...BB, start: "delivery" }, "2027-01-07", null)).toMatchObject({
      deadline: null,
      reasons: ["policy_window_unknown"],
    });
    expect(watchWindow({ ...BB, days: null }, "2027-01-07", null).deadline).toBeNull();
    expect(
      watchWindow({ ...BB, policy_status: "to_confirm" }, "2027-01-07", false).reasons,
    ).toEqual(["policy_needs_review"]);
  });
});

describe("receipt plan", () => {
  const { normalized } = simulatedReading(TODAY);
  it("watches only product lines with a SKU and a price; the bag without SKU is listed, not watched", () => {
    const p = planReceipt(normalized, merchants, policies, null);
    expect(p).toMatchObject({
      status: "completed",
      failure_code: null,
      merchant_id: "m-bb",
      purchase_date: "2027-01-07",
      total_cents: 86341,
      currency: "CAD",
      store_ref: "960",
    });
    expect(
      p.items.map((i) => [i.line_number, i.sku, i.watch?.deadline ?? null, i.not_watched]),
    ).toEqual([
      [1, "99000001", "2027-03-08", null],
      [2, "99000002", "2027-03-08", null],
      [3, "99000003", "2027-03-08", null],
      [4, null, null, "sku_missing"],
    ]);
    expect(p.items[0]!.watch!.policy_id).toBe("p-bb");
  });
  it("unknown store → nothing watched, to review", () => {
    const other = normalizeReceipt({
      ...simulatedBestBuyReceipt(TODAY),
      merchant: { name: "BEST BUY MOBILE", country: "CA", region: null, storeNumber: null },
    });
    const p = planReceipt(other, merchants, policies, null);
    expect(p).toMatchObject({
      status: "needs_review",
      failure_code: "merchant_unknown",
      merchant_id: null,
    });
    expect(p.items.every((i) => i.watch === null && i.not_watched === "merchant_unknown")).toBe(
      true,
    );
  });
  it("unreadable date → nothing watched; known store without policy → watched with unknown deadline", () => {
    const noDate = normalizeReceipt({
      ...simulatedBestBuyReceipt(TODAY),
      purchase: { date: null, time: null, transactionNumber: null, currency: "CAD" },
    });
    expect(planReceipt(noDate, merchants, policies, null)).toMatchObject({
      status: "needs_review",
      failure_code: "purchase_date_unknown",
    });
    const p = planReceipt(normalized, merchants, new Map(), null);
    expect(p.status).toBe("completed");
    expect(p.items[0]!.watch).toEqual({ policy_id: null, deadline: null });
  });
  it("a SKU that is not digits is never trusted", () => {
    const r = simulatedBestBuyReceipt(TODAY);
    r.lines[0] = { ...r.lines[0]!, sku: "ABC-123" };
    expect(planReceipt(normalizeReceipt(r), merchants, policies, null).items[0]).toMatchObject({
      sku: null,
      watch: null,
      not_watched: "sku_missing",
    });
  });
});

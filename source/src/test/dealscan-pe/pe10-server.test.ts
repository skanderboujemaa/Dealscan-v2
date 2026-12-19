import { expect, test } from "vitest";
import { pePilot, type PeRpc } from "@/lib/pe10.server";

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const owner = id(1);
const today = "2026-12-15";
const row = (n: number) => {
  const base = { merchant_id: id(5), product_id: id(200 + n), variant_key: "", country: "CA", currency: "CAD", seller: "merchant", zone_key: "store:1203", channel: "in_store" };
  return {
    watch_id: id(n), context_id: id(100 + n), deadline: "2027-01-11", user_id: owner, status: "not_monitored",
    purchase_date: "2026-12-12", paid_unit_price: "34.97", quantity: "1", receipt_id: id(3), receipt_item_id: id(300 + n),
    ...base, official_domain: "example.invalid",
    context_key: [base.merchant_id, base.product_id, base.variant_key, base.country, base.currency, base.seller, base.zone_key, base.channel].join("|"),
  };
};
const snapshotOf = (rows: ReturnType<typeof row>[]) => ({
  today, complete: true, dispatch_allowed: false, rows,
  plan: rows.map(({ watch_id, context_id, deadline }) => ({ watch_id, context_id, deadline })),
});
const setup = (data: unknown, user = owner) => {
  const calls: string[] = [];
  const rpc: PeRpc = async (name) => { calls.push(name); return { data, error: null }; };
  return { calls, make: () => pePilot(rpc, user, "1", owner) };
};

test("one authorized watch gives one simulated job, never dispatchable", async () => {
  const { make, calls } = setup(snapshotOf([row(10)]));
  const plan = await make().simulatedPlan();
  expect(plan.jobs).toHaveLength(1);
  expect(plan.jobs[0]?.watchIds).toEqual([id(10)]);
  expect(plan.authorized).toBe(1);
  expect(plan.dispatch_allowed).toBe(false);
  expect(plan.jobs[0]?.dispatch_allowed).toBe(false);
  expect(plan.jobs[0]?.blockedBy).toContain("variant_identity_unverified");
  expect(plan.jobs[0]?.blockedBy).toContain("commercial_rights_unverified");
  expect(calls).toEqual(["dealscan_pe_admission_snapshot"]);
});

test("no authorization gives no job", async () => {
  const plan = await setup(snapshotOf([])).make().simulatedPlan();
  expect(plan.jobs).toEqual([]);
  expect(plan.batches).toBe(0);
});

test("a watch whose commercial key does not match is not planned", async () => {
  const plan = await setup(snapshotOf([{ ...row(10), context_key: "re14:x" }])).make().simulatedPlan();
  expect(plan.admitted).toBe(0);
  expect(plan.jobs).toEqual([]);
});

test("another signed-in user is refused before any database call", () => {
  const { make, calls } = setup(snapshotOf([row(10)]), id(99));
  expect(make).toThrow();
  expect(calls).toEqual([]);
});

test("a snapshot carrying another user's row is rejected", async () => {
  await expect(setup(snapshotOf([{ ...row(10), user_id: id(99) }])).make().simulatedPlan()).rejects.toThrow();
});

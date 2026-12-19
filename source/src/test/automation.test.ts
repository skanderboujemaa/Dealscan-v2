import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { processAuthorizedObservations, processPriceCollections, verificationEvidence } from "@/lib/automation.server";
import { verifyPrice } from "@/lib/price-verify";
import type { SearchProvider } from "@/lib/search-provider";

type Admin = SupabaseClient<Database>;
const base = { kind: "advertised", usage_rights: "internal_use_and_mutualization", identity_confirmed: true, unit_price: 5, currency: "CAD" };
const completeEvidence = {
  gtin: "064420010025", variant_key: "2L", seller: "Walmart", zone_key: "store:03007", channel: "in_store",
  unit_price: 5, currency: "CAD", fetched_at: "2026-12-12T04:00:00.000Z", available: true,
  usage_rights: "internal_use_and_mutualization",
};

function result<T>(data: T, error: unknown = null) {
  const query: any = { data, error };
  for (const method of ["select", "eq", "neq", "is", "in", "order", "limit", "single", "maybeSingle"]) query[method] = () => query;
  query.then = (resolve: (value: { data: T; error: unknown }) => unknown) => resolve({ data, error });
  return query as any;
}

describe("Automatisation des modules existants — données isolées", () => {
  it("bloque un prix indicatif non autorisé et un prix de ticket", () => {
    expect(verificationEvidence({ ...base, usage_rights: "not_validated", evidence: completeEvidence })).toBeNull();
    expect(verificationEvidence({ ...base, kind: "paid", evidence: completeEvidence })).toBeNull();
    expect(verificationEvidence({ ...base, identity_confirmed: false, evidence: completeEvidence })).toBeNull();
  });

  it("accepte une preuve autorisée complète sans modifier les dix contrôles", () => {
    const evidence = verificationEvidence({ ...base, evidence: completeEvidence });
    expect(evidence).toMatchObject(completeEvidence);
    expect(verifyPrice(evidence!, {
      gtin: "064420010025", variant_key: "2L", seller: "Walmart", zone_key: "store:03007",
      channel: "in_store", currency: "CAD", is_complete: true,
    }, new Date("2026-12-12T05:00:00.000Z")).passed).toBe(true);
  });

  it("ne suppose aucun champ quand la preuve autorisée est incomplète", () => {
    const evidence = verificationEvidence({ ...base, evidence: null });
    expect(evidence).toMatchObject({ gtin: null, available: null, usage_rights: null, kind: "advertised" });
  });

  it("refuse une preuve dont le prix ou la devise contredit l'observation", () => {
    expect(verificationEvidence({ ...base, evidence: { ...completeEvidence, unit_price: 4 } })).toMatchObject({ unit_price: null });
    expect(verificationEvidence({ ...base, evidence: { ...completeEvidence, currency: "USD" } })).toMatchObject({ currency: null });
  });

  it("déclenche Verify → Eligibility → Refund pour une observation autorisée", async () => {
    const observation = { id: "observation-test", ...base, evidence: completeEvidence };
    const existing: { observation_id: string }[] = [];
    const admin = { from: (table: string) => table === "price_observations" ? result([observation]) : result(existing) } as unknown as Admin;
    const calls: string[] = [];
    const summary = await processAuthorizedObservations(admin, {
      verify: async (_admin, id, evidence) => {
        calls.push(id);
        expect(evidence).toMatchObject(completeEvidence);
        return { verified: true, assessed: 3, claims: 3 };
      },
    });
    expect(calls).toEqual(["observation-test"]);
    expect(summary).toMatchObject({ examined: 1, verified: 1, assessed: 3, claims: 3, failures: 0 });
  });

  it("un fournisseur désactivé ne prend aucune tâche et fait aucun appel", async () => {
    let searches = 0;
    const provider: SearchProvider = { key: "SIMULATED_TEST_ONLY", costPerQueryUsd: 0, search: async () => { searches++; return { items: [], costUsd: 0, ms: 0 }; } };
    const admin = { rpc: () => { throw new Error("CLAIM_FORBIDDEN_WHEN_DISABLED"); } } as unknown as Admin;
    const summary = await processPriceCollections(admin, {}, { provider });
    expect(summary).toMatchObject({ enabled: false, claimed: 0, externalCalls: 0 });
    expect(searches).toBe(0);
  });
});

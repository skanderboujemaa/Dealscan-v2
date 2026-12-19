import { describe, expect, it } from "vitest";
import { creditRate, type PricingRegistry } from "@/lib/cost-engine";
import { cheapestPurchase, expectedMutualization, simulate, type Connector, type Scenario } from "@/lib/economic-simulation";
import { runLoad } from "./support/price-load-sim";

const SCAVIO = [{ name: "Hobby", price: 15, credits: 3000, concurrency: 1 }, { name: "Project", price: 30, credits: 10000, concurrency: 5 }, { name: "Bootstrap", price: 100, credits: 50000, concurrency: 10 },
  { name: "Startup", price: 250, credits: 150000, concurrency: 15 }, { name: "Growth", price: 500, credits: 500000, concurrency: 50 }];
const walmart: Connector = { merchant: "walmart.ca", share: 1, readCredits: 2, identCredits: 0, plans: SCAVIO };
const base: Scenario = { users: 1000, tickets: 8, products: 10, watchDays: 30, reuseRate: 0, mutualization: 0, fx: 1.4371, connectors: [walmart], billing: "marginal", referencePlan: "Growth", aiReadCad: null, infraCad: null, notificationCad: null };

describe("taux de change daté", () => {
  const reg: PricingRegistry = { providers: { s: { label: "S", currency: "USD", fx_to_cad: 1.4371, fx_confirmed: true, active_plan: null, reference_plan: "Hobby",
    fx_rates: [{ rate: 1.4, valid_from: "2026-12-01", confirmed: false }, { rate: 1.4371, valid_from: "2026-12-11", confirmed: true, source: "Banque du Canada" }],
    plans: [{ name: "Hobby", kind: "recurring", price: 15, credits: 3000, valid_from: "2026-12-01" }] } } };
  it("une opération antérieure garde le taux de son époque ; le taux officiel s'applique à partir de sa date", () => {
    expect(creditRate(reg, "s", "2026-12-09T10:00:00Z")).toMatchObject({ commercial: (15 / 3000) * 1.4, status: "estimated" });
    expect(creditRate(reg, "s", "2026-12-13T10:00:00Z")).toMatchObject({ commercial: (15 / 3000) * 1.4371, status: "confirmed" });
  });
});

describe("simulations économiques", () => {
  it("surveillance seule au forfait Growth, sans mutualisation : 2 400 relevés × 2 crédits ≈ 6,90 CAD", () => {
    const r = simulate(base);
    expect(r.creditsPerMonth).toBe(4_800_000);
    expect(r.watch).toBeCloseTo(6.8981, 4);
    expect(simulate({ ...base, fx: 1.4 }).watch).toBeCloseTo(6.72, 4);
    expect(r.verdict).toBe("exceeds");
  });
  it("un coût inconnu n'est jamais compté comme zéro : sous le plafond, rien n'est démontré tant qu'un poste est inconnu", () => {
    const low = simulate({ ...base, mutualization: 0.95 });
    expect(low.knownTotal).toBeLessThan(1);
    expect(low.verdict).toBe("not_demonstrated");
    expect(low.unknown).toContain("Lecture des tickets par IA");
    expect(simulate({ ...base, mutualization: 0.95, aiReadCad: 0.1, infraCad: 0.05, notificationCad: 0.01 }).verdict).toBe("within");
  });
  it("une enseigne non mesurée n'hérite pas du coût de Walmart", () => {
    const r = simulate({ ...base, connectors: [{ ...walmart, share: 0.25 }, { merchant: "autres", share: 0.75, readCredits: null, identCredits: null, plans: null }] });
    expect(r.coveredShare).toBe(0.25);
    expect(r.watch).toBeCloseTo(6.8981 / 4, 3);
    expect(r.unknown.some((u) => u.includes("75 %"))).toBe(true);
  });
  it("forfait partiellement utilisé : un seul utilisateur paie un forfait entier", () => {
    expect(cheapestPurchase(SCAVIO, 4800)).toMatchObject({ plan: "Project", count: 1, price: 30, utilization: 0.48 });
    const r = simulate({ ...base, users: 1, billing: "purchased" });
    expect(r.watch + r.unusedPlan).toBeCloseTo(30 * 1.4371, 3);
  });
  it("réutilisation, sources gratuites, mutualisation et durée agissent chacune sur leur poste", () => {
    const withIdent = { ...base, connectors: [{ ...walmart, identCredits: 5 }] };
    expect(simulate(withIdent).identification).toBeCloseTo(80 * 5 * 0.0014371, 4);
    expect(simulate({ ...withIdent, reuseRate: 0.9 }).identification).toBeCloseTo(8 * 5 * 0.0014371, 4);
    expect(simulate({ ...base, mutualization: 0.9 }).watch).toBeCloseTo(0.6898, 4);
    expect(simulate({ ...base, connectors: [{ ...walmart, freeShare: 0.5 }] }).watch).toBeCloseTo(3.449, 3);
    expect(simulate({ ...base, watchDays: 90 }).watch).toBeCloseTo(20.694, 2);
    expect(expectedMutualization(100, 1_000_000)).toBeLessThan(0.001);
    expect(expectedMutualization(10_000_000, 100_000)).toBeGreaterThan(0.98);
  });
});

describe("tests de charge logiciels (fournisseur simulé, horloge virtuelle)", () => {
  const faults = { failRate: 0.02, rateLimitRate: 0.005, crashRate: 0.002 };
  for (const [contexts, concurrency] of [[1000, 1], [1000, 5], [10_000, 50]] as const)
    it(`${contexts} contextes × 3 acheteurs, concurrence ${concurrency}, pannes injectées : aucun doublon, aucune tâche perdue, aucun conflit`, async () => {
      const r = await runLoad({ contexts, buyersPerContext: 3, concurrency, ...faults });
      expect(r.created).toBe(contexts);
      expect(r.duplicatesRejected).toBe(contexts * 2);
      expect(r.done + r.failed + r.uncertain).toBe(contexts);
      expect(r).toMatchObject({ lost: 0, duplicateExecutions: 0, conflicts: 0 });
      expect(r.maxInFlight).toBeLessThanOrEqual(concurrency);
      expect(r.uncertain).toBe(r.crashes);
      expect(r.creditsSpent).toBe(r.done * 2);
    });
  it("crédits insuffisants : jamais au-delà du solde, le reste est bloqué de façon visible", async () => {
    const r = await runLoad({ contexts: 1000, concurrency: 5, credits: 600 });
    expect(r.creditsSpent).toBe(600);
    expect(r).toMatchObject({ done: 300, blocked_budget: 700, lost: 0 });
  });
});

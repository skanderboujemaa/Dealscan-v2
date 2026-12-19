import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { legacyProviderPathBlocked } from "@/lib/pe23-worker";

// Only this test module can simulate the historical path with injected in-memory providers.
vi.mock("@/lib/pe23-worker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pe23-worker")>();
  return { ...actual, legacyProviderPathBlocked: vi.fn(actual.legacyProviderPathBlocked) };
});
import { externalSearchEnabled, hasPaidOperator, indicativePrice, shouldSearch, type SearchProvider } from "@/lib/search-provider";
import { collectPrice, searchIdentity, type SearchStore } from "@/lib/search-provider.server";

// Réponses SIMULÉES uniquement : aucun prix réel.
function mockProvider(items: { title: string; url: string; domain: string; description: string }[]) {
  const p: SearchProvider & { calls: string[] } = { key: "mock", costPerQueryUsd: 0.0006, calls: [], async search(q) { p.calls.push(q); return { items, costUsd: 0.0006, ms: 5 }; } };
  return p;
}
function memStore(failCompleteOnce = false) {
  const lookups = new Map<string, any>(); const obs = new Map<string, any>(); const jobs = new Map<string, any>(); const learned: any[] = [];
  let fail = failCompleteOnce;
  const s: SearchStore = {
    async getLookup(src, k) { return lookups.get(`${src}|${k}`) ?? null; },
    async saveLookup(src, k, found, payload) { lookups.set(`${src}|${k}`, { found, fetchedAt: new Date().toISOString(), payload }); },
    async learn(_p, purpose, o) { learned.push({ purpose, ...o }); },
    async upsertObservation(o) { obs.set(o.observationKey, o); },
    async completeJob(id, m) { if (fail) { fail = false; throw new Error("interruption simulée"); } jobs.set(id, { status: "completed", ...m }); },
  };
  return { s, lookups, obs, jobs, learned };
}
const SIM = [{ title: "SIMULATED Natrel 3,25 % 2L", url: "https://www.walmart.ca/x", domain: "www.walmart.ca", description: "SIMULATED_TEST_ONLY 064420010025 Current price is CAD$6.48" }];
const job = { id: "j1", contextId: "ctx", cycle: "2026-12-12", merchantId: "m", merchantDomain: "walmart.ca", currency: "CAD", query: "Walmart Natrel 3.25 2L 064420010025", gtin: "064420010025" };

describe("Connecteur de recherche interchangeable", () => {
  beforeEach(() => { vi.mocked(legacyProviderPathBlocked).mockReturnValue(false); });
  afterEach(() => { vi.mocked(legacyProviderPathBlocked).mockReset(); });
  it("PE-23 : le verrou réel bloque recherche de prix et identité même sur demande", async () => {
    const actual = await vi.importActual<typeof import("@/lib/pe23-worker")>("@/lib/pe23-worker");
    vi.mocked(legacyProviderPathBlocked).mockImplementation(actual.legacyProviderPathBlocked);
    const p = mockProvider(SIM); const m = memStore();
    expect((await collectPrice(p, m.s, job, true)).outcome).toBe("disabled");
    expect((await searchIdentity(p, m.s, { gtin: job.gtin, receiptCode: job.gtin, description: "SIM" }, true)).outcome).toBe("disabled");
    expect(p.calls).toHaveLength(0);
    expect(m.obs.size).toBe(0);
    expect(m.lookups.size).toBe(0);
  });
  it("désactivé par défaut en production", async () => {
    expect(externalSearchEnabled({})).toBe(false);
    const p = mockProvider(SIM); const m = memStore();
    expect((await collectPrice(p, m.s, job, false)).outcome).toBe("disabled");
    expect(p.calls).toHaveLength(0);
  });
  it("refuse les opérateurs payants", () => { expect(hasPaidOperator('"x" site:walmart.ca')).toBe(true); expect(hasPaidOperator("Walmart Natrel")).toBe(false); });
  it("une collecte par contexte et cycle, sans doublon ni rappel, reprise après interruption", async () => {
    const p = mockProvider(SIM); const m = memStore(true);
    await expect(collectPrice(p, m.s, job, true)).rejects.toThrow("interruption");
    const r = await collectPrice(p, m.s, job, true); // reprise
    expect(r.outcome).toBe("reuse_success");
    expect(p.calls).toHaveLength(1);
    expect(m.obs.size).toBe(1);
    expect(m.jobs.get("j1").status).toBe("completed");
    expect([...m.obs.values()][0]).toMatchObject({ unitPrice: 6.48 });
  });
  it("le prix trouvé reste indicatif et filtré par domaine de l'enseigne", () => {
    expect(indicativePrice(SIM, "walmart.ca", "064420010025")).toMatchObject({ kind: "advertised", verified: false, gtinOnPage: true });
    expect(indicativePrice(SIM, "metro.ca", "064420010025")).toBeNull();
  });
  it("un échec n'est pas relancé avant expiration", () => {
    const now = Date.parse("2026-12-12T00:00:00Z");
    expect(shouldSearch({ found: false, fetchedAt: "2026-12-01T00:00:00Z" }, now).call).toBe(false);
    expect(shouldSearch({ found: false, fetchedAt: "2026-10-01T00:00:00Z" }, now).call).toBe(true);
  });
  it("identité : le code doit apparaître dans un résultat ; un seul appel par référence", async () => {
    const p = mockProvider([{ title: "SIMULATED Gnocchi", url: "https://metro.ca/p/058441900557", domain: "metro.ca", description: "" }]); const m = memStore();
    const a = await searchIdentity(p, m.s, { gtin: "0058441900557", receiptCode: "058441900550", description: "TOM MOZ GN" }, true);
    expect(a.outcome).toBe("code_found");
    await searchIdentity(p, m.s, { gtin: "0058441900557", receiptCode: "058441900550", description: "TOM MOZ GN" }, true);
    expect(p.calls).toHaveLength(1);
    const n = await searchIdentity(mockProvider([{ title: "Gnocchi", url: "u", domain: "d", description: "nom seulement" }]), memStore().s, { gtin: "0058441900816", receiptCode: "058441900810", description: "x" }, true);
    expect(n.outcome).toBe("not_found");
  });
});

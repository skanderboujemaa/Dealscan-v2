import { describe, expect, it } from "vitest";
import { MemoryQueue, backoffMs, chooseProvider, classifyFailure, processTasks, type CollectionTask, type ProviderCap } from "@/lib/price-queue";
import { planCollections, type WatchRef } from "@/lib/price-mutualization";

const cycle = "2026-12-14";
const ref = (i: number, over: Partial<WatchRef> = {}): WatchRef => ({ id: `w${i}`, userId: "u1", country: "CA", merchant: "walmart.ca", gtin: "036000566178", store: "1203", channel: "online", seller: "walmart.ca", currency: "CAD", ...over });
const rowsOf = (refs: WatchRef[], provider = "scavio", cost = 2) => planCollections(refs, null).collections.map((c) => { const r = refs.find((x) => x.id === c.watchIds[0])!; return { cycle, collectionKey: c.key, provider, gtin: r.gtin, store: r.store, itemId: `item-${r.gtin}`, cost }; });
/** Fournisseur simulé : compte les appels, mesure les appels simultanés, peut échouer à la demande. */
function simulated(ms = 5, fail?: (task: CollectionTask, n: number) => Error | null) {
  const s = { calls: [] as string[], flying: 0, peak: 0 };
  const exec = async (task: CollectionTask) => {
    s.flying++; s.peak = Math.max(s.peak, s.flying); s.calls.push(task.collectionKey);
    await new Promise((r) => setTimeout(r, ms));
    s.flying--;
    const error = fail?.(task, s.calls.filter((k) => k === task.collectionKey).length);
    if (error) throw error;
    return { outcome: "price_unchanged", credits: task.cost, ms };
  };
  return { s, exec };
}

describe("file des relevés de prix (fournisseurs simulés)", () => {
  it("un produit dans plusieurs magasins : une tâche par magasin ; plusieurs achats du même contexte : une seule", () => {
    const refs = [ref(1), ref(2), ref(3, { store: "3007" }), ref(4, { store: "1061" }), ref(5, { gtin: "072799018849" })];
    const q = new MemoryQueue({ scavio: { concurrency: 1, credits: 100 } });
    expect(q.plan(rowsOf(refs))).toBe(4);
    expect(q.plan(rowsOf(refs))).toBe(0); // replanification du même cycle : aucun doublon
    expect(new Set(q.tasks.map((t) => `${t.gtin}@${t.store}`))).toEqual(new Set(["036000566178@1203", "036000566178@3007", "036000566178@1061", "072799018849@1203"]));
  });
  it("prix national confirmé : une seule tâche pour tous les magasins", () => {
    const refs = [ref(1), ref(2, { store: "3007" }), ref(3, { store: "1061" })];
    expect(planCollections(refs, { merchants: { "walmart.ca": "national" } }).requests).toBe(1);
  });
  it("5 workers simultanés, concurrence 1 : jamais deux appels en même temps, aucune tâche perdue, aucun doublon", async () => {
    const q = new MemoryQueue({ scavio: { concurrency: 1, credits: 1000 } });
    q.plan(rowsOf(Array.from({ length: 40 }, (_, i) => ref(i, { gtin: String(100000000000 + i) }))));
    const { s, exec } = simulated(2);
    // Un worker qui ne trouve rien à prendre s'arrête ; le déclencheur le relance au passage suivant.
    for (let round = 0; round < 60 && q.tasks.some((t) => t.status !== "done"); round++) await Promise.all([1, 2, 3, 4, 5].map((w) => processTasks(q, `w${w}`, ["scavio"], exec)));
    expect(s.peak).toBe(1);
    expect(s.calls).toHaveLength(40);
    expect(new Set(s.calls).size).toBe(40);
    expect(q.tasks.every((t) => t.status === "done")).toBe(true);
  });
  it("concurrence 5 (forfait supérieur) : 5 appels simultanés au plus, toutes les tâches faites une fois", async () => {
    const q = new MemoryQueue({ scavio: { concurrency: 5, credits: 1000 } });
    q.plan(rowsOf(Array.from({ length: 100 }, (_, i) => ref(i, { gtin: String(100000000000 + i) }))));
    const { s, exec } = simulated(2);
    await Promise.all(Array.from({ length: 12 }, (_, w) => processTasks(q, `w${w}`, ["scavio"], exec, { maxTasks: 200 })));
    for (let round = 0; round < 20 && q.tasks.some((t) => t.status !== "done"); round++) await Promise.all(Array.from({ length: 12 }, (_, w) => processTasks(q, `w${w}`, ["scavio"], exec)));
    expect(s.peak).toBeLessThanOrEqual(5);
    expect(s.peak).toBeGreaterThan(1);
    expect(s.calls).toHaveLength(100);
    expect(new Set(s.calls).size).toBe(100);
  });
  it("réservation concurrente des crédits : jamais au-delà du solde ; le reste est bloqué de façon visible", async () => {
    const q = new MemoryQueue({ scavio: { concurrency: 5, credits: 10 } });
    q.plan(rowsOf(Array.from({ length: 8 }, (_, i) => ref(i, { gtin: String(100000000000 + i) }))));
    const { s, exec } = simulated(2);
    for (let round = 0; round < 5; round++) await Promise.all([1, 2, 3, 4, 5, 6].map((w) => processTasks(q, `w${w}`, ["scavio"], exec)));
    expect(s.calls).toHaveLength(5);
    expect(q.caps["scavio"]?.credits).toBe(0);
    expect(q.tasks.filter((t) => t.status === "blocked_budget")).toHaveLength(3);
    // Crédits revenus : les tâches bloquées repartent sans être replanifiées.
    q.caps["scavio"]!.credits = 6;
    await processTasks(q, "w1", ["scavio"], exec);
    expect(q.tasks.every((t) => t.status === "done")).toBe(true);
  });
  it("interruption : le verrou expire, le résultat est incertain, la tâche n'est ni relancée ni refacturée dans le cycle", async () => {
    let clock = 0;
    const q = new MemoryQueue({ scavio: { concurrency: 1, credits: 100 } }, () => clock);
    q.plan(rowsOf([ref(1)]));
    const [lost] = await q.claim("w-mort", "scavio", 1);
    expect(await q.claim("w2", "scavio", 1)).toHaveLength(0); // verrou encore valide
    clock += 151_000;
    expect(await q.claim("w2", "scavio", 1)).toHaveLength(0);
    expect(q.tasks[0]).toMatchObject({ status: "uncertain", outcome: "result_unknown", attempts: 1 });
    await q.complete(lost!, { status: "done", outcome: "late", creditsSpent: 2, durationMs: 1 });
    expect(q.tasks[0]).toMatchObject({ status: "uncertain" });
    clock += 3_600_000;
    expect(await q.claim("w3", "scavio", 1)).toHaveLength(0);
    // Le cycle suivant replanifie normalement le même contexte.
    expect(q.plan(rowsOf([ref(1)]).map((r) => ({ ...r, cycle: "2026-12-15" })))).toBe(1);
  });
  it("tentatives bornées : trois interruptions ou trois échecs, puis la tâche est en échec visible", async () => {
    let clock = 0;
    const q = new MemoryQueue({ scavio: { concurrency: 1, credits: 100 } }, () => clock);
    q.plan(rowsOf([ref(1)]));
    const { s, exec } = simulated(0, () => new Error("Scavio HTTP 500"));
    for (let i = 0; i < 6; i++) { await processTasks(q, "w1", ["scavio"], exec, { now: () => clock }); clock += 20 * 60_000; }
    expect(s.calls).toHaveLength(3);
    expect(q.tasks[0]).toMatchObject({ status: "failed", attempts: 3 });
    expect(q.caps["scavio"]?.credits).toBe(100);
  });
  it("erreur 429 : reprise plus tard, sans tentative comptée ni crédit consommé, et le fournisseur est laissé tranquille", async () => {
    let clock = 0;
    const q = new MemoryQueue({ scavio: { concurrency: 1, credits: 100 } }, () => clock);
    q.plan(rowsOf([ref(1), ref(2, { gtin: "072799018849" })]));
    const { s, exec } = simulated(0, (_t, n) => (clock === 0 && n === 1 ? new Error("Scavio HTTP 429") : null));
    const first = await processTasks(q, "w1", ["scavio"], exec, { now: () => clock });
    expect(first).toMatchObject({ done: 0, retried: 1 });
    expect(s.calls).toHaveLength(1);
    expect(q.tasks[0]).toMatchObject({ status: "retry", outcome: "rate_limited", attempts: 0 });
    clock += backoffMs(1);
    expect(await processTasks(q, "w1", ["scavio"], exec, { now: () => clock })).toMatchObject({ done: 2 });
    expect(classifyFailure(new Error("BlueCart HTTP 429"))).toBe("rate_limited");
    expect(classifyFailure(new Error("Scavio HTTP 401"))).toBe("key_refused");
    expect(backoffMs(10)).toBe(15 * 60_000);
  });
  it("choix du fournisseur : l'exact d'abord ; l'indicatif seulement à défaut ; jamais un prix d'un autre magasin présenté comme local", () => {
    const scavio = (credits: number | null): ProviderCap => ({ key: "scavio", localized: true, cost: 2, credits, canLocate: (s) => s === "1203" });
    const bluecart = (credits: number | null): ProviderCap => ({ key: "bluecart", localized: false, cost: 1, credits, canLocate: () => false });
    const ctx = { scope: "local" as const, store: "1203" };
    expect(chooseProvider(ctx, [scavio(10), bluecart(10)])).toEqual({ provider: "scavio", cost: 2, indicative: false });
    expect(chooseProvider(ctx, [scavio(0), bluecart(10)])).toEqual({ provider: "bluecart", cost: 1, indicative: true });
    expect(chooseProvider(ctx, [scavio(0), bluecart(10)], false)).toEqual({ provider: "scavio", cost: 2, indicative: false });
    expect(chooseProvider({ scope: "local", store: "3007" }, [scavio(10), bluecart(10)])).toMatchObject({ provider: "bluecart", indicative: true });
    expect(chooseProvider({ scope: "national", store: null }, [bluecart(10)])).toEqual({ provider: "bluecart", cost: 1, indicative: false });
    expect(chooseProvider(ctx, [scavio(0), bluecart(0)])).toMatchObject({ provider: "scavio" });
    expect(chooseProvider(ctx, [])).toBeNull();
  });
  it("performance simulée : 1 000 contextes, réponses de 6,4 s, selon la concurrence du forfait", async () => {
    const run = async (concurrency: number) => {
      let clock = 0;
      const q = new MemoryQueue({ scavio: { concurrency, credits: 1e6 } }, () => clock);
      q.plan(rowsOf(Array.from({ length: 1000 }, (_, i) => ref(i, { gtin: String(100000000000 + i) }))));
      // Temps simulé : chaque vague de `concurrency` appels dure 6,4 s.
      while (q.tasks.some((t) => t.status !== "done")) {
        const wave = await q.claim("w", "scavio", concurrency);
        for (const t of wave) await q.complete(t, { status: "done", outcome: "price_unchanged", creditsSpent: 2, durationMs: 6400 });
        clock += 6400;
      }
      return Math.round(clock / 60_000);
    };
    expect(await run(1)).toBe(107);
    expect(await run(5)).toBe(21);
    expect(await run(50)).toBe(2);
  });
});

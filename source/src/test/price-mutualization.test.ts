import { describe, expect, it } from "vitest";
import { collectionKey, fanOut, planCollections, scopeOf, servesStore, type ScopeConfig, type WatchRef } from "@/lib/price-mutualization";

const base = { country: "CA", merchant: "walmart.ca", gtin: "036000566178", store: "01203", channel: "store", seller: "walmart", currency: "CAD" };
const watch = (id: number, over: Partial<WatchRef> = {}): WatchRef => ({ ...base, id: `w${id}`, userId: `u${id}`, ...over });
const shared: ScopeConfig = { commercial_sharing: true };
const local = (i: number) => String(1000 + i);

describe("mutualisation exacte des relevés de prix (données simulées)", () => {
  it("1 produit, 1 000 utilisateurs, même magasin : 1 relevé au lieu de 1 000", () => {
    const plan = planCollections(Array.from({ length: 1000 }, (_, i) => watch(i)), shared);
    expect(plan).toMatchObject({ requests: 1, saved: 999 });
    expect(fanOut(plan, plan.collections[0]!.key)).toHaveLength(1000);
  });
  it("1 produit dans 100 magasins : 100 relevés sous prix local, 1 seul sous prix national confirmé", () => {
    const watches = Array.from({ length: 1000 }, (_, i) => watch(i, { store: local(i % 100) }));
    expect(planCollections(watches, shared)).toMatchObject({ requests: 100, saved: 900 });
    expect(planCollections(watches, { ...shared, merchants: { "walmart.ca": "national" } })).toMatchObject({ requests: 1, saved: 999 });
  });
  it("le niveau de prix se règle par enseigne ; local par défaut", () => {
    const config: ScopeConfig = { merchants: { "ikea.com": "national" } };
    expect(scopeOf(config, "ikea.com")).toBe("national");
    expect(scopeOf(config, "walmart.ca")).toBe("local");
    expect(scopeOf(null, "walmart.ca")).toBe("local");
  });
  it("aucun mélange entre magasins : un relevé de Mississauga ne sert jamais un achat de Candiac", () => {
    expect(servesStore("local", "1203", "01203")).toBe(true);
    expect(servesStore("local", "1061", "01203")).toBe(false);
    expect(servesStore("local", "1203", null)).toBe(false);
    expect(servesStore("local", null, "01203")).toBe(false);
    expect(servesStore("national", "1061", "01203")).toBe(true);
    const plan = planCollections([watch(1), watch(2, { store: "1061" })], shared);
    const candiac = collectionKey({ ...base, store: "1203" }, "local")!;
    expect(fanOut(plan, candiac)).toEqual(["w1"]);
  });
  it("pays, enseigne, variante, canal, vendeur, devise et conditions promotionnelles séparent les contextes", () => {
    const variants: Partial<WatchRef>[] = [{}, { country: "US" }, { merchant: "costco.ca" }, { variant: "pack-2" }, { channel: "online" }, { seller: "marketplace-x" }, { currency: "USD" }, { conditions: "member" }, { gtin: "072799018849" }];
    const plan = planCollections(variants.map((v, i) => watch(i, v)), shared);
    expect(plan.requests).toBe(variants.length);
    expect(fanOut(plan, collectionKey({ ...base, conditions: "member" }, "local")!)).toEqual(["w7"]);
  });
  it("prix payés, quantités et échéances différents : un seul relevé, chaque achat évalué pour lui-même", () => {
    const purchases = [{ id: "w1", paid: 32.98, qty: 1, until: "2027-01-08" }, { id: "w2", paid: 29.98, qty: 2, until: "2026-12-20" }, { id: "w3", paid: 26.98, qty: 1, until: "2027-01-08" }, { id: "w4", paid: 32.98, qty: 1, until: "2026-12-10" }];
    const plan = planCollections(purchases.map((p, i) => watch(i + 1)), shared);
    expect(plan.requests).toBe(1);
    const observed = { price: 26.98, on: "2026-12-13" };
    const served = fanOut(plan, plan.collections[0]!.key);
    const amounts = purchases.filter((p) => served.includes(p.id) && p.until >= observed.on && p.paid > observed.price).map((p) => [p.id, Math.round((p.paid - observed.price) * p.qty * 100) / 100]);
    expect(amounts).toEqual([["w1", 6], ["w2", 6]]);
  });
  it("une variation de prix ou une promotion publique reste dans le même contexte ; un prix réservé en ouvre un autre", () => {
    const key = collectionKey(base, "local");
    expect(collectionKey({ ...base, conditions: "public" }, "local")).toBe(key);
    expect(collectionKey({ ...base, conditions: "member" }, "local")).not.toBe(key);
  });
  it("sans magasin connu sous prix local, la surveillance n'est rattachée à aucun relevé commun", () => {
    const plan = planCollections([watch(1, { store: null }), watch(2)], shared);
    expect(plan).toMatchObject({ unplaced: ["w1"], requests: 1 });
  });
  it("partage commercial désactivé : rien n'est mutualisé entre utilisateurs, seulement entre les achats d'un même utilisateur", () => {
    const watches = [...Array.from({ length: 1000 }, (_, i) => watch(i)), watch(5000, { userId: "u1" })];
    expect(planCollections(watches, null)).toMatchObject({ requests: 1000, saved: 1 });
    expect(planCollections(watches, shared)).toMatchObject({ requests: 1, saved: 1000 });
  });
  it("économie théorique mesurée : 10 000 achats, 500 produits, 20 magasins", () => {
    const watches = Array.from({ length: 10_000 }, (_, i) => watch(i, { gtin: String(100000000000 + (i % 500)), store: local(Math.floor(i / 500) % 20) }));
    const plan = planCollections(watches, shared);
    expect(plan.requests).toBe(10_000);
    const dense = planCollections(Array.from({ length: 10_000 }, (_, i) => watch(i, { gtin: String(100000000000 + (i % 50)), store: local(i % 4) })), shared);
    expect(dense).toMatchObject({ requests: 100, saved: 9_900 });
    expect(dense.savedShare).toBeCloseTo(0.99);
  });
});

import { describe, expect, it } from "vitest";
import { allocate, alertLevel, buildLedger, creditRate, projectUserCost, summarize, type LookupRow, type PricingRegistry, type TaskRow } from "@/lib/cost-engine";
import { isIdentified, monitorStatus, priceFacts } from "@/lib/watch-status";
import { chooseProvider, type ProviderCap } from "@/lib/price-queue";

// Données simulées, jamais écrites en base : aucune dépense fictive n'apparaît comme réelle.
const pricing: PricingRegistry = { providers: {
  scavio: { label: "Scavio", currency: "USD", fx_to_cad: 1.4, fx_confirmed: true, active_plan: "Essai", reference_plan: "Hobby", plans: [
    { name: "Essai", kind: "trial", price: 0, credits: null, valid_from: "2026-12-01" }, { name: "Hobby", kind: "recurring", price: 15, credits: 3000, valid_from: "2026-12-01" }] },
  bluecart: { label: "BlueCart", currency: "USD", fx_to_cad: 1.4, active_plan: "Essai", reference_plan: null, plans: [{ name: "Essai", kind: "trial", price: 0, credits: 95, valid_from: "2026-12-01" }] } } };
const at = "2026-12-13T11:00:00.000Z";
const lookup = (over: Partial<LookupRow>): LookupRow => ({ source: "scavio", key: "item:1", found: true, at, forGtin: "036000566178", calls: 1, creditsTotal: 2, credits: 2, durationMs: 4000, ...over });
const task = (over: Partial<TaskRow>): TaskRow => ({ id: "t1", provider: "scavio", merchant: "walmart.ca", collectionKey: "k1", itemId: "1", gtin: "036000566178", status: "done", outcome: "price_unchanged", cost: 2, creditsSpent: 2, durationMs: 4000, watchCount: 1, at, error: null, ...over });
const base = { receipts: [], merchantOf: () => "walmart.ca", pricing, beneficiaries: [{ gtin: "0036000566178", userId: "u1", receiptId: "r1" }] };

describe("tarification", () => {
  it("crédits gratuits : rien de payé, mais coût commercial au tarif récurrent de référence", () => {
    expect(creditRate(pricing, "scavio", at)).toEqual({ paid: 0, commercial: (15 / 3000) * 1.4, status: "confirmed" });
  });
  it("tarif récurrent inconnu ou fournisseur absent : coût inconnu, jamais inventé", () => {
    expect(creditRate(pricing, "bluecart", at)).toMatchObject({ paid: 0, commercial: null, status: "unknown" });
    expect(creditRate(pricing, "autre", at).status).toBe("unknown");
    expect(creditRate(null, "scavio", at).status).toBe("unknown");
  });
  it("taux de change non confirmé : estimation ; tarif hors période de validité : inconnu", () => {
    const p: PricingRegistry = { providers: { scavio: { ...pricing.providers["scavio"]!, fx_confirmed: false } } };
    expect(creditRate(p, "scavio", at).status).toBe("estimated");
    expect(creditRate(pricing, "scavio", "2026-11-01T00:00:00Z").commercial).toBeNull();
  });
});

describe("journal économique", () => {
  it("un relevé de la file déjà cumulé dans la fiche du produit n'est compté qu'une fois", () => {
    const entries = buildLedger({ ...base, lookups: [lookup({ calls: 3, creditsTotal: 6 })], tasks: [task({})] });
    expect(entries.reduce((n, e) => n + (e.credits ?? 0), 0)).toBe(6);
    expect(entries.map((e) => [e.operation, e.credits])).toEqual([["identification", 2], ["price_watch", 2], ["price_watch", 2]]);
  });
  it("même référence relue deux fois : une seule écriture", () => {
    expect(buildLedger({ ...base, lookups: [lookup({}), lookup({})], tasks: [task({}), task({})] })).toHaveLength(2);
  });
  it("recherche sans résultat : coût d'échec ; relevé déjà fait dans le cycle : 0 crédit et mutualisé", () => {
    const entries = buildLedger({ ...base, lookups: [lookup({ key: "search:x", found: false, creditsTotal: 1 })], tasks: [task({ outcome: "already_read", creditsSpent: 0 })] });
    expect(entries[0]).toMatchObject({ operation: "identification", failed: true, credits: 1 });
    expect(entries[1]).toMatchObject({ credits: 0, commercialCad: 0, mutualized: true, status: "confirmed" });
  });
  it("appel au résultat incertain : crédit supposé facturé, marqué estimé", () => {
    const [e] = buildLedger({ ...base, lookups: [], tasks: [task({ status: "uncertain", outcome: "result_unknown", creditsSpent: null })] });
    expect(e).toMatchObject({ credits: 2, status: "estimated", failed: true, outcome: "result_unknown" });
  });
  it("lecture du ticket : coût inconnu tant que le prix n'est pas journalisé ; reprise : conserve le coût historique", () => {
    const receipt = { id: "r1", userId: "u1", merchant: "walmart.ca", at, fileSize: 391333, aiCalls: 1, ocrMs: 36756, ocrReused: false, aliasReused: 10 };
    const entries = buildLedger({ ...base, lookups: [], tasks: [], receipts: [receipt, { ...receipt, id: "r2", ocrReused: true }] });
    expect(entries.find((e) => e.ref === "receipt:r1:read")).toMatchObject({ credits: null, commercialCad: null, status: "unknown", reusedIdentification: true });
    expect(entries.find((e) => e.ref === "receipt:r2:read")).toMatchObject({ credits: null, commercialCad: null, status: "unknown" });
  });
});

describe("répartition et synthèse", () => {
  it("dépense mutualisée : répartie entre les bénéficiaires réels, sans être comptée plusieurs fois", () => {
    const shares = allocate({ commercialCad: 0.014, beneficiaries: ["u1", "u2", "u3", "u4"] });
    expect([...shares.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(0.014, 10);
    expect(shares.get("u1")).toBeCloseTo(0.0035, 10);
    expect(allocate({ commercialCad: null, beneficiaries: ["u1"] }).size).toBe(0);
  });
  it("coût par utilisateur, par observation et part inconnue signalée", () => {
    const entries = buildLedger({ ...base, lookups: [lookup({ calls: 3, creditsTotal: 6 }), lookup({ source: "bluecart", key: "item:9", creditsTotal: 1, credits: 1 })], tasks: [] });
    const s = summarize(entries, { month: "2026-12", activeUsers: 2, identifiedProducts: 1, observations: 2, tickets: 1 });
    expect(s.credits).toBe(7);
    expect(s.paidCad).toBe(0);
    expect(s.commercialCad).toBeCloseTo(6 * 0.007, 6);
    expect(s.perUserMonth).toBeCloseTo(0.021, 6);
    expect(s.partial).toBe(true);
    expect(s.byProvider.find((b) => b.key === "bluecart")).toMatchObject({ credits: 1, unknown: 1 });
    expect(summarize(entries, { month: "2027-01", activeUsers: 2, identifiedProducts: 1, observations: 2, tickets: 1 }).operations).toBe(0);
  });
  it("seuils d'alerte : 0,80 vigilance, 0,90 risque, 1,00 plafond", () => {
    expect([0.5, 0.8, 0.9, 1, null].map((v) => alertLevel(v))).toEqual(["ok", "watch", "risk", "ceiling", "unknown"]);
    expect(alertLevel(0.7, { watch: 0.6, risk: 0.9, ceiling: 1 })).toBe("watch");
  });
  it("projection de référence : 8 tickets × 10 produits, 30 jours, sans mutualisation ⇒ plafond dépassé et mutualisation requise chiffrée", () => {
    const p = projectUserCost({ tickets: 8, products: 10, watchDays: 30, readCredits: 2, identCredits: 4, creditCad: 0.007 });
    expect(p.watch).toBeCloseTo(33.6, 4);
    expect(p.identification).toBeCloseTo(2.24, 4);
    expect(p.level).toBe("ceiling");
    expect(p.sharingNeeded).toBeNull(); // l'identification seule dépasse déjà 1 CAD : la mutualisation ne suffit pas
    const reused = projectUserCost({ tickets: 8, products: 10, watchDays: 30, readCredits: 2, identCredits: 4, creditCad: 0.007, reuseRate: 0.9 });
    expect(reused.sharingNeeded).toBe(44);
    expect(projectUserCost({ tickets: 8, products: 10, watchDays: 30, readCredits: 2, identCredits: 4, creditCad: 0.007, reuseRate: 0.9, sharing: 44 }).level).not.toBe("ceiling");
  });
});

describe("corrections de la phase 3", () => {
  const windowStart = "2026-12-13T11:00:00.000Z";
  const watching = { watchStatus: "watching", watchUntil: "2027-01-08", today: "2026-12-13", drop: false, providerAvailable: true, identificationFunded: true };
  it("une identification confirmée n'est jamais perdue faute de prix, de magasin ou de crédits", () => {
    expect(isIdentified(false, true)).toBe(true);
    expect(isIdentified(true, false)).toBe(true);
    expect(isIdentified(false, false)).toBe(false);
  });
  it("un prix d'un autre magasin lu aujourd'hui par une source financée ne vaut pas un relevé local", () => {
    const facts = priceFacts({ localized: false, latestAt: "2026-12-13T11:09:00.000Z", failedAt: null, sources: ["bluecart"] }, windowStart, () => true);
    expect(facts).toEqual({ hasPrice: true, readInWindow: false, refreshFailed: false, refreshFunded: false });
    expect(monitorStatus({ ...watching, ...facts })).toBe("suspended_credits");
  });
  it("prix local conservé avec sa date : suspendu si la source locale n'a plus de crédits, actif sinon", () => {
    const price = { localized: true, latestAt: "2026-12-12T11:04:00.000Z", failedAt: null, sources: ["scavio"] };
    expect(monitorStatus({ ...watching, ...priceFacts(price, windowStart, () => false) })).toBe("suspended_credits");
    expect(monitorStatus({ ...watching, ...priceFacts(price, windowStart, () => true) })).toBe("active");
  });
  it("source locale sans crédits : aucune requête indicative automatique chez un autre fournisseur", () => {
    const caps: ProviderCap[] = [{ key: "scavio", localized: true, cost: 2, credits: 0, canLocate: () => true }, { key: "bluecart", localized: false, cost: 1, credits: 35, canLocate: () => false }];
    expect(chooseProvider({ scope: "local", store: "1203" }, caps, false)).toEqual({ provider: "scavio", cost: 2, indicative: false });
  });
});

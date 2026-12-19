import { describe, expect, it } from "vitest";
import { pilotGate, type PilotRow } from "@/lib/search-provider";
import { hintFromTitle, scavioProvider } from "@/lib/scavio.server";

// Aucun appel réseau : réponses simulées au format documenté par Scavio.
const fake = (reply: unknown, seen: { url: string; body: any }[] = []) => (async (url: any, init: any) => {
  seen.push({ url: String(url), body: JSON.parse(init.body) });
  return new Response(JSON.stringify(reply), { status: 200 });
}) as unknown as typeof fetch;

describe("Scavio — Walmart Canada", () => {
  it("demande la fiche pour le magasin et le code postal du ticket et conserve la localisation réellement retournée", async () => {
    const seen: { url: string; body: any }[] = [];
    const p = scavioProvider({ SCAVIO_API_KEY: "k" }, fake({ data: { id: "111", sku: "111", title: "Produit simulé", price: 2.5, price_strikethrough: 3, currency: "CAD", gtin: "000111222333",
      seller_name: "Walmart", is_marketplace_seller: false, availability_status: "IN_STOCK", out_of_stock: false, location: { store_id: "1203", city: "Candiac" }, fulfillment: {} }, credits_used: 2 }, seen));
    const res = await p.getProduct("111", { storeId: "1203", postalCode: "J5R0B4" });
    expect(seen[0]!.body).toEqual({ product_id: "111", domain: "ca", store_id: "1203", delivery_zip: "J5R0B4" });
    expect(res.offer).toMatchObject({ upc: "000111222333", price: 2.5, wasPrice: 3, returnedStore: "1203", returnedLocation: "Candiac", inStock: true });
    expect(res.credits).toBe(2);
  });
  it("refuse de lire une fiche sans magasin ni code postal", async () => {
    await expect(scavioProvider({ SCAVIO_API_KEY: "k" }, fake({})).getProduct("111", { storeId: "1203" })).rejects.toThrow();
  });
  it("recherche web par code-barres : fiche walmart.ca retenue et désignation tirée seulement si le résultat cite le code", async () => {
    const p = scavioProvider({ SCAVIO_API_KEY: "k" }, fake({ data: { organic_results: [
      { title: "UPC 000111222333 - Biscuits Simulés Érable 300 g | Barcode Lookup", link: "https://exemple.test/000111222333", snippet: "" },
      { title: "Autre produit sans rapport", link: "https://exemple.test/x", snippet: "rien" },
      { title: "Biscuits simulés | Walmart Canada", link: "https://www.walmart.ca/en/ip/biscuits-simules/6000123456789", snippet: "UPC 000111222333" },
      { title: "https://www.walmart.ca/ip/6ZZZ5DEFG52G", link: "https://www.walmart.ca/ip/6ZZZ5DEFG52G", snippet: "No information is available for this page." },
    ] }, credits_used: 1 }));
    const res = await p.webSearch!("000111222333");
    expect(res.candidates.map((c) => c.itemId)).toEqual(["6000123456789"]);
    expect(res.hints).toEqual(["Biscuits Simulés Érable 300 g", "Biscuits simulés"]);
  });
  it("retrouve une fiche walmart.ca citée dans un titre et retient un titre qui recoupe le libellé du ticket, jamais un titre sans rapport", async () => {
    const p = scavioProvider({ SCAVIO_API_KEY: "k" }, fake({ data: { organic_results: [
      { title: "https://www.walmart.ca/ip/6ABC5DEFG52G", link: "https://www.google.com/goto?url=x", snippet: "000111222333" },
      { title: "https://www.walmart.ca/en/ip/couches-simulees...", link: "https://www.google.com/goto?url=y" },
      { title: "Couches Simulées Ajustement 360 Taille 5 ...", link: "https://www.google.com/goto?url=z" },
      { title: "Canne à pêche simulée complète", link: "https://www.google.com/goto?url=w" },
    ] }, credits_used: 1 }));
    const res = await p.webSearch!("000111222333", "CS 360 G S5");
    expect(res.candidates.map((c) => c.itemId)).toEqual(["6ABC5DEFG52G"]);
    expect(res.hints).toEqual(["Couches Simulées Ajustement 360 Taille 5"]);
  });
  it("ne tire aucune désignation d'un titre réduit au code", () => {
    expect(hintFromTitle("000111222333 - UPC lookup")).toBeNull();
  });
});

describe("Garde du pilote : plafond de crédits et aucune exécution concurrente", () => {
  const now = Date.parse("2026-12-13T02:00:00Z");
  const row = (key: string, payload: unknown, fetchedAt = "2026-12-13T01:00:00Z"): PilotRow => ({ key, found: true, payload, fetchedAt });
  it("refuse une requête qui ferait dépasser 20 crédits", () => {
    const rows = [row("item:A", { credits_total: 10 }), row("search:x", { credits_total: 9 }), row("match:1", { credits_total: 50 })];
    expect(pilotGate(rows, 1, 20, now)).toBe("ok");
    expect(pilotGate(rows, 2, 20, now)).toBe("budget_exhausted");
  });
  it("attend tant qu'une requête réservée il y a moins de 150 s n'est pas terminée", () => {
    expect(pilotGate([row("item:A", { state: "reserved" }, "2026-12-13T01:59:00Z")], 1, 20, now)).toBe("busy");
    expect(pilotGate([row("item:A", { refresh_attempt_at: "2026-12-13T01:59:30Z" }, "2026-12-13T01:00:00Z")], 1, 20, now)).toBe("busy");
    expect(pilotGate([row("item:A", { state: "reserved" }, "2026-12-13T01:50:00Z")], 1, 20, now)).toBe("ok");
  });
});

import { coveredBy, nextPilotStep, type PilotTarget } from "@/lib/search-provider";
import { runOfferPass } from "@/lib/bluecart.server";

describe("phase 1 : relevés enchaînés sans double lecture", () => {
  const now = Date.parse("2026-12-13T12:00:00Z");
  const since = Date.parse("2026-12-13T11:00:00Z");
  const local = { upc: "036000566178", store: "1203", price: 26.98, verified: true, fetchedAt: "2026-12-13T11:00:30Z" };
  const target = (covered: boolean): PilotTarget => ({ gtin: "036000566178", receiptCode: "3600056617", status: "confirmed", brand: "Huggies", name: "Little Movers", quantityLabel: null, paidPrice: 32.98, store: "01203", covered });
  const item = (): PilotRow => ({ key: "item:ABC", found: true, payload: { offer: { upc: "036000566178" } }, fetchedAt: "2026-12-12T11:00:00Z" });

  it("un prix du même magasin relevé aujourd'hui évite la lecture chez l'autre fournisseur", () => {
    expect(coveredBy([local], "036000566178", "01203", since)).toBe(true);
    expect(nextPilotStep([target(true)], [item()], 100, { now, refreshBefore: new Date(since).toISOString() })).toBeNull();
    expect(nextPilotStep([target(false)], [item()], 100, { now, refreshBefore: new Date(since).toISOString() })).toMatchObject({ kind: "product", selection: "refresh" });
  });
  it("un autre magasin, un relevé d'hier, un lieu non vérifié ou un autre produit ne couvrent rien", () => {
    expect(coveredBy([{ ...local, store: "1061" }], "036000566178", "01203", since)).toBe(false);
    expect(coveredBy([{ ...local, fetchedAt: "2026-12-12T11:00:30Z" }], "036000566178", "01203", since)).toBe(false);
    expect(coveredBy([{ ...local, verified: false }], "036000566178", "01203", since)).toBe(false);
    expect(coveredBy([{ ...local, price: null }], "036000566178", "01203", since)).toBe(false);
    expect(coveredBy([local], "072799018849", "01203", since)).toBe(false);
    expect(coveredBy([local], "036000566178", null, since)).toBe(false);
  });
  it("la concurrence autorisée borne les appels en cours ; une actualisation close ne retient plus rien", () => {
    const flying = (k: string): PilotRow => ({ key: k, found: false, payload: { state: "reserved" }, fetchedAt: new Date(now - 5_000).toISOString() });
    expect(pilotGate([flying("item:A")], 1, null, now, 1)).toBe("busy");
    expect(pilotGate([flying("item:A")], 1, null, now, 5)).toBe("ok");
    expect(pilotGate([1, 2, 3, 4, 5].map((n) => flying(`item:${n}`)), 1, null, now, 5)).toBe("busy");
    const attempt = new Date(now - 5_000).toISOString();
    expect(pilotGate([{ key: "item:A", found: true, payload: { refresh_attempt_at: attempt, refresh_done_at: new Date(now - 1_000).toISOString() }, fetchedAt: "2026-12-12T11:00:00Z" }], 1, null, now)).toBe("ok");
  });
  it("12 relevés simulés s'enchaînent dans une seule exécution, la source locale d'abord", async () => {
    let clock = 0; const order: string[] = [];
    const queue = (key: string, n: number, ms: number) => { let left = n; return { key, step: async () => { if (left <= 0) return { status: "done" }; left--; clock += ms; order.push(key); return { status: "called" }; } }; };
    const pass = await runOfferPass([queue("scavio", 6, 6_400), queue("bluecart", 1, 3_000)], { now: () => clock });
    expect(pass).toMatchObject({ total: 7, calls: { scavio: 6, bluecart: 1 }, stop: "done", ms: 41_400 });
    expect(order.at(-1)).toBe("bluecart");
  });
  it("s'arrête au temps alloué, quand un autre appel est en cours, et sur une erreur sans boucler", async () => {
    let clock = 0;
    const slow = await runOfferPass([{ key: "a", step: async () => { clock += 17_000; return { status: "called" }; } }], { now: () => clock });
    expect(slow).toMatchObject({ total: 5, stop: "time_budget" });
    let second = 0;
    const busy = await runOfferPass([{ key: "a", step: async () => ({ status: "busy" }) }, { key: "b", step: async () => { second++; return { status: "called" }; } }]);
    expect(busy).toMatchObject({ total: 0, stop: "busy" });
    expect(second).toBe(0);
    const failing = await runOfferPass([{ key: "a", step: async () => { throw new Error("x"); } }]);
    expect(failing).toMatchObject({ total: 0, last: { a: "failed" } });
  });
});

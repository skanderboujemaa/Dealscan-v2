import { describe, expect, it } from "vitest";
import { linkBlockers } from "@/lib/merchant-matching";
import { matchReadingOutcome, qualifyOnlinePrice } from "@/lib/online-price";
import { priceFacts } from "@/lib/watch-status";

const market = { domain: "walmart.ca", sellers: ["walmart", "walmart canada", "walmart.ca"], currency: "CAD", provider: "bluecart_walmart_ca" };
const binding = { taskId: "11111111-1111-4111-8111-111111111111", attempt: 1, itemId: "6000200936574", gtin: "0629025350459", title: "Yogourt à boire fraise-banane, 6x93ml", variantKey: "6x93ml" };
const at = "2026-12-17T00:10:00.000Z";
const body = (over: Record<string, unknown> = {}, offer: Record<string, unknown> = {}) => ({
  request_info: { success: true }, request_parameters: { walmart_domain: "walmart.ca" }, location_info: { store_id: "1061" },
  product: { item_id: "6000200936574", upc: "629025350459", title: "Yogourt à boire fraise-banane, 6x93ml", buybox_winner: { price: 3.47, currency: "CAD", seller: { name: "Walmart" }, availability: { in_stock: true }, ...offer } }, ...over,
});

describe("prix en ligne non localisé", () => {
  it("accepte un prix du site sans confirmation de magasin et le marque en ligne, jamais magasin", () => {
    const q = qualifyOnlinePrice(binding, body(), at, market);
    expect(q.reasons).toEqual([]);
    expect(q.proof).toMatchObject({ zone_key: "online", channel: "online", price_scope: "online_unlocalized", unit_price: 3.47, returned_store: "1061", currency: "CAD", seller: "merchant" });
  });
  it("refuse un vendeur tiers", () => expect(qualifyOnlinePrice(binding, body({}, { seller: { name: "Marchand tiers" } }), at, market).reasons).toEqual(["seller_unconfirmed"]));
  it("refuse une devise contradictoire", () => expect(qualifyOnlinePrice(binding, body({}, { currency: "USD" }), at, market).reasons).toEqual(["currency_contradicted"]));
  it("déduit la devise du marché confirmé quand la fiche n'en donne pas, et garde la provenance", () => {
    const q = qualifyOnlinePrice(binding, body({}, { currency: undefined }), at, { ...market, country: "CA", currencySymbols: ["$"] });
    expect(q.reasons).toEqual([]);
    expect(q.proof).toMatchObject({ currency: "CAD", currency_source: "market_inferred", market_country: "CA" });
  });
  it("garde la provenance d'une devise donnée par la fiche", () => expect(qualifyOnlinePrice(binding, body(), at, market).proof).toMatchObject({ currency_source: "provider_stated" }));
  it("refuse un symbole étranger sans code de devise", () => expect(qualifyOnlinePrice(binding, body({}, { currency: undefined, currency_symbol: "€" }), at, { ...market, currencySymbols: ["$"] }).reasons).toEqual(["currency_contradicted"]));
  it("refuse un autre marché que le site de l'enseigne", () => expect(qualifyOnlinePrice(binding, body({ request_parameters: { walmart_domain: "walmart.com" } }), at, market).reasons).toEqual(["market_unconfirmed"]));
  it("refuse un autre code-barres", () => {
    const b = body(); (b.product as { upc: string }).upc = "036000566178";
    expect(qualifyOnlinePrice(binding, b, at, market).reasons).toEqual(["barcode_mismatch"]);
  });
  it("accepte un titre reformulé qui porte la même variante, refuse une autre variante", () => {
    const same = body(); (same.product as { title: string }).title = "Drinkable yogurt strawberry-banana 6 x 93 ml";
    expect(qualifyOnlinePrice(binding, same, at, market).reasons).toEqual([]);
    const other = body(); (other.product as { title: string }).title = "Drinkable yogurt strawberry-banana 12 x 93 ml";
    expect(qualifyOnlinePrice(binding, other, at, market).reasons).toEqual(["variant_unconfirmed"]);
  });
  it("refuse un article indisponible ou sans prix", () => expect(qualifyOnlinePrice(binding, body({}, { price: null, availability: { in_stock: false } }), at, market).reasons).toEqual(["availability_unconfirmed", "price_invalid"]));
});

describe("surveillance en ligne : relevé et rattachement", () => {
  const window = "2026-12-16T11:00:00.000Z";
  const price = { localized: false, latestAt: at, failedAt: null, sources: ["bluecart_walmart_ca"] };
  it("un prix d'un autre magasin ne vaut pas relevé", () => expect(priceFacts(price, window, () => true)).toMatchObject({ readInWindow: false, refreshFunded: false }));
  it("un prix en ligne vaut relevé pour une surveillance en ligne", () => expect(priceFacts({ ...price, scope: "online" }, window, () => true)).toMatchObject({ readInWindow: true, refreshFunded: true }));
  const facts = { identityConfirmed: true, matchVerified: true, variantKey: "6x93ml", zoneKey: "unknown", decision: "allowed" as const };
  it("portée magasin : le magasin doit être connu", () => expect(linkBlockers(facts)).toEqual(["store_unknown"]));
  it("portée en ligne : le magasin n'est pas requis", () => expect(linkBlockers({ ...facts, scope: "online_unlocalized" })).toEqual([]));
});

describe("correspondance marchande renouvelée par le relevé", () => {
  it("renouvelle quand la fiche relue confirme l'identité, même si le prix est refusé pour une autre raison", () => {
    expect(matchReadingOutcome([]).action).toBe("renew");
    expect(matchReadingOutcome(["availability_unconfirmed", "seller_unconfirmed"]).action).toBe("renew");
    expect(matchReadingOutcome(qualifyOnlinePrice(binding, body(), at, market).reasons).action).toBe("renew");
  });
  it("envoie en requalification une identité incertaine, sans preuve de prix", () => {
    const q = qualifyOnlinePrice(binding, body({ product: { item_id: "6000200936574", upc: "062600000019", title: "Yogourt à boire fraise-banane, 6x93ml", buybox_winner: { price: 3.47, seller: { name: "Walmart" }, availability: { in_stock: true } } } }), at, market);
    expect(q.proof).toBeNull();
    expect(matchReadingOutcome(q.reasons)).toEqual({ action: "requalify", reasons: ["barcode_mismatch"] });
    expect(matchReadingOutcome(["variant_unconfirmed", "price_invalid"]).action).toBe("requalify");
  });
  it("ne renouvelle ni ne requalifie sur une panne passagère du fournisseur", () => {
    expect(matchReadingOutcome(["provider_failure"]).action).toBe("none");
  });
});

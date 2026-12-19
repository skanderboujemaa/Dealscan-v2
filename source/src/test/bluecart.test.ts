import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { legacyProviderPathBlocked } from "@/lib/pe23-worker";

// Only this test module can simulate the historical path with injected in-memory providers.
vi.mock("@/lib/pe23-worker", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pe23-worker")>();
  return { ...actual, legacyProviderPathBlocked: vi.fn(actual.legacyProviderPathBlocked) };
});
import { callsOf, isFresh, labelAffinity, matchState, nextPilotStep, refreshWindowStart, offerLocation, offerSearchTerm, rankCandidates, sameUpc, termKey, type OfferCandidate, type OfferProvider, type PilotRow, type PilotTarget } from "@/lib/search-provider";
import { collectOffer, type SearchStore } from "@/lib/search-provider.server";
import { blueCartProvider } from "@/lib/bluecart.server";

// Aucun appel réseau. Libellés repris des résultats du pilote ; prix et codes des fiches simulés.
const t = (gtin: string, o: Partial<PilotTarget> = {}): PilotTarget => ({ gtin, receiptCode: "SIM", status: "confirmed", brand: "Marque", name: `Produit ${gtin}`, quantityLabel: null, paidPrice: null, store: "3007", ...o });
const c = (itemId: string, title: string, price: number | null = null): OfferCandidate => ({ itemId, productId: null, title, price });
const COLA = [c("A", "Pepsi Diet Caffeine Free Cola 355 mL cans, pack of 12", 7.47), c("B", "Coca-Cola Soda Pop Bottles, 710 mL, 6 Pack", 3.98), c("C", "Coca-Cola Cans, 355 mL, 24 Pack", 15.14), c("D", "Coca-Cola Soda Pop Bottle, 500 mL", 2.87)];
const BUENO = [c("M", "KINDER BUENO Mini Milk Chocolate Covered Crispy Wafers With Hazelnut Cream, 18 Individually Wrapped Mini Wafer Bars Per Pack, 97 g", 3.97), c("W", "KINDER BUENO White Chocolate and Hazelnut Cream Candy Bars, Single Pack contains 2 Individually Wrapped Bars", 1.68), c("G", "KINDER BUENO Milk Chocolate Covered Crispy Wafer Bars With Hazelnut Cream, 2 Individually Wrapped Wafer Bars Per Pack, 43 g", 1.68)];

describe("Sélection DealScan, commune à tous les fournisseurs", () => {
  it("nettoie la requête : marque réelle conservée, marque parasite et répétitions retirées", () => {
    expect(offerSearchTerm({ brand: "Ferrero Rocher, Nutella", name: "Nutella", quantityLabel: "725 g" })).toBe("Nutella 725 g");
    expect(offerSearchTerm({ brand: "Kinder Bueno", name: "Bueno", quantityLabel: "43 g" })).toBe("Kinder Bueno 43 g");
    expect(offerSearchTerm({ brand: null, name: "Fromage suisse", quantityLabel: null })).toBe("Fromage suisse");
  });
  it("classe tous les résultats par marque, désignation et format, pas par position", () => {
    expect(rankCandidates({ gtin: "1", brand: "Coca-Cola", name: "Coca-Cola", quantityLabel: "710 ml" }, COLA)[0]!.candidate.itemId).toBe("B");
    expect(rankCandidates({ gtin: "1", brand: "Kinder Bueno", name: "Bueno", quantityLabel: "43 g" }, BUENO)[0]!.candidate.itemId).toBe("G");
  });
  it("n'utilise jamais le prix : un prix identique au prix payé ne change ni le score ni l'ordre", () => {
    const facts = { gtin: "1", brand: "Coca-Cola", name: "Coca-Cola", quantityLabel: "710 ml" };
    const ranked = rankCandidates({ ...facts, paidPrice: 2.87 }, COLA);
    expect(ranked).toEqual(rankCandidates(facts, COLA));
    expect(ranked[0]!.candidate.itemId).toBe("B");
    expect(ranked.every((r) => !r.proven)).toBe(true);
  });
  it("écarte une fiche déjà lue au code-barres différent et place en tête celle dont le code concorde", () => {
    const ranked = rankCandidates({ gtin: "0067000104022", brand: "Coca-Cola", name: "Coca-Cola", quantityLabel: "710 ml" }, COLA, { B: "069000204283", D: "067000104022" });
    expect(ranked.map((r) => r.candidate.itemId)).not.toContain("B");
    expect(ranked[0]).toMatchObject({ candidate: { itemId: "D" }, proven: true });
  });
});

describe("File de résolution des produits non identifiés", () => {
  const unknown = t("0036000566178", { status: "not_identified", brand: null, name: null, exactTerm: "036000566178" });
  it("recherche d'abord par l'identifiant exact, zéros initiaux conservés", () => {
    expect(nextPilotStep([unknown], [], 40)).toMatchObject({ kind: "search", term: "036000566178", key: termKey("036000566178") });
  });
  it("lit le premier résultat sans score, s'arrête après deux fiches au code-barres différent, et ne confirme que par le code-barres", () => {
    const found: PilotRow = { key: termKey("036000566178"), found: true, payload: { candidates: [c("X", "Titre sans rapport"), c("Y", "Autre"), c("Z", "Encore")] } };
    expect(nextPilotStep([unknown], [found], 40)).toMatchObject({ kind: "product", itemId: "X" });
    const wrong = (id: string): PilotRow => ({ key: `item:${id}`, found: true, payload: { offer: { upc: "111111111111" } } });
    expect(nextPilotStep([unknown], [found, wrong("X")], 40)).toMatchObject({ kind: "product", itemId: "Y" });
    expect(nextPilotStep([unknown], [found, wrong("X"), wrong("Y")], 40)).toBeNull();
    expect(nextPilotStep([unknown], [found, { key: "item:X", found: true, payload: { offer: { upc: "036000566178" } } }], 40)).toBeNull();
  });
  it("ne refait pas une recherche infructueuse tant qu'elle est valide", () => {
    expect(nextPilotStep([unknown], [{ key: termKey("036000566178"), found: false, payload: { candidates: [] }, fetchedAt: new Date().toISOString() }], 40)).toBeNull();
  });
});

describe("Mémoire évolutive (tous fournisseurs)", () => {
  const cola = t("0067000104022", { brand: "Coca-Cola", name: "Coca-Cola", quantityLabel: "710 ml" });
  const search: PilotRow = { key: termKey("Coca-Cola 710 ml"), found: true, payload: { candidates: COLA } };
  const DAY = 86_400_000; const now = Date.parse("2027-06-01T00:00:00Z"); const ago = (d: number) => new Date(now - d * DAY).toISOString();
  it("ne dépasse jamais le plafond : seules les recherches et les fiches comptent, pas les correspondances", () => {
    const rows: PilotRow[] = Array.from({ length: 10 }, (_, i) => ({ key: `item:${i}`, found: false, payload: null }));
    expect(nextPilotStep([t("999")], rows, 10)).toBeNull();
    const given: PilotRow = { key: "match:999", found: false, payload: { pinned_item_id: "P" } };
    expect(nextPilotStep([t("999")], [...rows.slice(1), given], 10)).toMatchObject({ kind: "product", itemId: "P", selection: "pinned" });
  });
  it("ne refait jamais une recherche, même lancée avec une ancienne requête rattachée au produit", () => {
    const old: PilotRow = { key: "search:ancienne requete", found: true, payload: { candidates: COLA } };
    const link: PilotRow = { key: `match:${cola.gtin}`, found: false, payload: { search_keys: [old.key] } };
    expect(nextPilotStep([cola], [old, link], 20)).toMatchObject({ kind: "product", itemId: "B" });
  });
  it("une première fiche incorrecte n'est pas un échec définitif : le meilleur candidat restant est lu", () => {
    const rows: PilotRow[] = [search, { key: "item:A", found: true, payload: { offer: { upc: "069000204283" } } }];
    expect(nextPilotStep([cola], rows, 20)).toMatchObject({ kind: "product", itemId: "B", selection: "ranked" });
  });
  it("un code-barres corrigé retrouve une fiche déjà lue pour un autre produit, sans recherche ni appel", () => {
    const fiche: PilotRow = { key: "item:Z", found: true, payload: { offer: { upc: "069000204283" } } };
    expect(nextPilotStep([t("0069000204283")], [fiche], 20)).toBeNull();
    expect(nextPilotStep([t("0069000204284")], [fiche], 20)).toMatchObject({ kind: "search" });
  });
  it("une erreur de sélection ou une recherche infructueuse redevient réexaminable après sa durée de validité, sur la même ligne", () => {
    const wrong = (d: number): PilotRow => ({ key: "item:B", found: true, payload: { offer: { upc: "069000204283" } }, fetchedAt: ago(d) });
    const others = ["A", "C", "D"].map((id): PilotRow => ({ key: `item:${id}`, found: true, payload: { offer: { upc: "069000204283" } }, fetchedAt: ago(1) }));
    expect(nextPilotStep([cola], [search, wrong(10), ...others.slice(0, 2)], 20, { now })).toBeNull();
    expect(nextPilotStep([cola], [search, wrong(100), ...others.slice(0, 1)], 20, { now })).toMatchObject({ kind: "product", itemId: "B", retryOf: { fetchedAt: ago(100) } });
    const miss = (d: number): PilotRow => ({ key: termKey("Coca-Cola 710 ml"), found: false, payload: {}, fetchedAt: ago(d) });
    expect(nextPilotStep([cola], [miss(5)], 20, { now })).toBeNull();
    expect(nextPilotStep([cola], [miss(40)], 20, { now })).toMatchObject({ kind: "search", retryOf: { fetchedAt: ago(40) } });
  });
  it("la durée de validité est réglable par nature de connaissance", () => {
    expect(isFresh("selection_error", ago(100), now)).toBe(false);
    expect(isFresh("selection_error", ago(100), now, { selection_error: 365 })).toBe(true);
    expect(isFresh("search_miss", ago(10), now, { search_miss: 7 })).toBe(false);
  });
  it("une correspondance confirmée périmée reste utilisable, à reconfirmer par la collecte programmée", () => {
    expect(matchState(ago(10), now)).toBe("confirmed");
    expect(matchState(ago(200), now)).toBe("to_reconfirm");
  });
  it("une reprise après expiration compte comme une requête supplémentaire", () => {
    expect(callsOf({ key: "item:B", found: true, payload: { calls: 2 } })).toBe(2);
    expect(callsOf({ key: "match:1", found: true, payload: {} })).toBe(0);
  });
  it("ne lit pas une fiche sans candidat crédible", () => {
    const target = t("111", { brand: "Aurora", name: "Antipasto Calabrese", quantityLabel: "500mL" });
    const rows: PilotRow[] = [{ key: termKey("Aurora Antipasto Calabrese 500mL"), found: true, payload: { candidates: [c("Z", "Great Value Swiss Cheese Slices", 4.98)] } }];
    expect(nextPilotStep([target], rows, 20)).toBeNull();
  });
  it("compare les codes-barres sans les zéros de tête et refuse les codes différents", () => {
    expect(sameUpc("062020000842", "0062020000842")).toBe(true);
    expect(sameUpc("062020000842", "065684116157")).toBe(false);
    expect(sameUpc(null, "")).toBe(false);
  });
  it("ne présente jamais le prix d'un autre magasin comme localisé", () => {
    expect(offerLocation("1203", "1061").location_verified).toBe(false);
    expect(offerLocation("01203", "1203").location_verified).toBe(true);
  });
  it("demande le magasin du ticket, n'utilise pas la recherche par GTIN et ne divulgue pas la clé", async () => {
    const urls: string[] = [];
    const ok = (async (u: string) => { urls.push(u); return new Response(JSON.stringify({ location_info: { store_id: 1061, city: "SIM" }, product: { item_id: "A", upc: "000000000017", buybox_winner: { price: 1.23, was_price: 2.34, rollback: true, availability: { in_stock: true }, seller: { name: "SIMULATED" } } } })); }) as unknown as typeof fetch;
    const res = await blueCartProvider({ BLUECART_API_KEY: "SIMKEY" }, ok).getProduct("A", { storeId: "3007" });
    expect(urls[0]).toContain("item_id=A");
    expect(urls[0]).toContain("store_id=3007");
    expect(urls[0]).not.toContain("gtin");
    expect(res.offer).toMatchObject({ price: 1.23, wasPrice: 2.34, promotion: "Rollback", inStock: true, returnedStore: "1061" });
    const ko = (async () => { throw new Error("https://x?api_key=SIMKEY"); }) as unknown as typeof fetch;
    await expect(blueCartProvider({ BLUECART_API_KEY: "SIMKEY" }, ko).searchProducts("x")).rejects.toThrow(/^BlueCart injoignable/);
  });
});

describe("Collecte quotidienne par fiche (préparée, éteinte)", () => {
  beforeEach(() => { vi.mocked(legacyProviderPathBlocked).mockReturnValue(false); });
  afterEach(() => { vi.mocked(legacyProviderPathBlocked).mockReset(); });
  function setup(returnedStore: string, confirmed = true, returnedUpc = "012345678905") {
    const lookups = new Map<string, any>(); const obs: any[] = []; const jobs: any[] = []; let calls = 0;
    if (confirmed) lookups.set("sim|match:012345678905", { found: true, fetchedAt: new Date().toISOString(), payload: { status: "confirmed", item_id: "A" } });
    const store: SearchStore = {
      async getLookup(s, k) { return lookups.get(`${s}|${k}`) ?? null; },
      async saveLookup(s, k, found, payload) { lookups.set(`${s}|${k}`, { found, fetchedAt: new Date().toISOString(), payload }); },
      async learn() {}, async upsertObservation(o) { obs.push(o); }, async completeJob(id, m) { jobs.push({ id, ...m }); },
    };
    const provider: OfferProvider = { key: "sim", merchantDomain: "sim.test", async searchProducts() { throw new Error("aucune recherche attendue"); },
      async getProduct(itemId) { calls++; return { credits: 1, ms: 1, raw: {}, offer: { itemId, productId: null, upc: returnedUpc, title: "SIM", brand: null, price: 1.23, wasPrice: null, promotion: null, inStock: true, seller: "SIM", currency: "CAD", returnedStore, returnedLocation: "SIM" } }; } };
    const job = { id: "j", contextId: "ctx", cycle: "2026-12-12", merchantId: "m", currency: "CAD", gtin: "012345678905", requestedStore: "3007" };
    return { store, provider, job, obs, jobs, lookups, calls: () => calls };
  }
  it("PE-23 : le verrou réel refuse même une collecte explicitement demandée", async () => {
    const actual = await vi.importActual<typeof import("@/lib/pe23-worker")>("@/lib/pe23-worker");
    vi.mocked(legacyProviderPathBlocked).mockImplementation(actual.legacyProviderPathBlocked);
    const off = setup("3007");
    expect((await collectOffer(off.provider, off.store, off.job, true)).outcome).toBe("disabled");
    expect(off.calls()).toBe(0);
    expect(off.obs).toHaveLength(0);
    expect(off.jobs).toHaveLength(0);
  });
  it("ne fait aucun appel quand rien n'est activé ou quand la référence n'est pas confirmée", async () => {
    const off = setup("3007");
    expect((await collectOffer(off.provider, off.store, off.job, false)).outcome).toBe("disabled");
    const unknown = setup("3007", false);
    expect((await collectOffer(unknown.provider, unknown.store, unknown.job, true)).outcome).toBe("sku_unconfirmed");
    expect(off.calls() + unknown.calls()).toBe(0);
  });
  it("n'attache pas au magasin du ticket un prix retourné pour un autre magasin", async () => {
    const other = setup("1061");
    expect((await collectOffer(other.provider, other.store, other.job, true)).outcome).toBe("price_other_store");
    expect(other.obs).toHaveLength(0);
  });
  it("une seule collecte par contexte et par jour sert tous les achats compatibles", async () => {
    const same = setup("3007");
    expect((await collectOffer(same.provider, same.store, same.job, true)).outcome).toBe("indicative_price");
    expect((await collectOffer(same.provider, same.store, { ...same.job, id: "j2" }, true)).outcome).toBe("reuse_success");
    expect(same.calls()).toBe(1);
    expect(same.obs).toHaveLength(1);
  });
  it("chaque collecte de prix revérifie l'identité sans appel supplémentaire et invalide la correspondance devenue fausse", async () => {
    const ok = setup("3007");
    await collectOffer(ok.provider, ok.store, ok.job, true);
    expect(ok.lookups.get("sim|item:A")).toMatchObject({ found: true });
    expect(ok.lookups.get("sim|match:012345678905").payload.status).toBe("confirmed");
    const changed = setup("3007", true, "036000291452");
    expect((await collectOffer(changed.provider, changed.store, changed.job, true)).outcome).toBe("identity_invalidated");
    expect(changed.lookups.get("sim|match:012345678905").payload.status).toBe("invalidated");
    expect(changed.obs).toHaveLength(0);
    expect(changed.calls()).toBe(1);
    expect((await collectOffer(changed.provider, changed.store, { ...changed.job, id: "j3", cycle: "2026-12-13" }, true)).outcome).toBe("sku_unconfirmed");
    expect(changed.calls()).toBe(1);
  });
});

describe("Recherche par libellé du ticket et actualisation quotidienne des prix", () => {
  const caramel = t("0072799018849", { status: "candidate", brand: null, name: null, exactTerm: "072799018849", description: "CARAMEL", paidPrice: 3.98 });
  const miss: PilotRow = { key: termKey("072799018849"), found: false, payload: { candidates: [] }, fetchedAt: new Date().toISOString() };
  it("après un code-barres sans résultat, cherche par le libellé imprimé sur le ticket, une seule fois", () => {
    expect(nextPilotStep([caramel], [miss], 40)).toMatchObject({ kind: "search", term: "CARAMEL", key: termKey("CARAMEL") });
    const none: PilotRow = { key: termKey("CARAMEL"), found: false, payload: { candidates: [] }, fetchedAt: new Date().toISOString() };
    expect(nextPilotStep([caramel], [miss, none], 40)).toBeNull();
  });
  const diaper = t("0036000566178", { status: "not_identified", brand: null, name: null, exactTerm: "036000566178", description: "HF 360 G S5", paidPrice: 32.98 });
  const SIZE5 = c("S5", "Huggies Little Movers HuggFit 360° Baby Diapers with 360° Waistband, Size 5 (27+ lbs), 100 Count", 41.97);
  const SIZE3 = c("S3", "Huggies Little Movers HuggFit 360° Baby Diapers with 360° Waistband, Size 3 (16-28 lbs), 26 Count", 15.97);
  const PULLUPS = c("PU", "Pull-Ups Night Time Training Pants, Giga Pack, Size 2T-6T", 32.98);
  it("recoupe un libellé abrégé avec un titre commercial : nombres, taille, début de mot, initiales", () => {
    expect(labelAffinity("HF 360 G S5", SIZE5.title)).toBe(1);
    expect(labelAffinity("HF 360 G S5", SIZE3.title)).toBeLessThan(1);
    expect(labelAffinity("HF 360 G S5", PULLUPS.title)).toBe(0);
    expect(labelAffinity("BAGUETT", "Your Fresh Market French-Style Baguette")).toBe(1);
    expect(labelAffinity("HF 360 G S5", "Frozen Entrée, 360 g")).toBeLessThan(1);
  });
  it("choisit la fiche par l'identité commerciale, jamais par le prix : la fiche au prix payé exact n'est pas lue", () => {
    const found: PilotRow = { key: termKey("HF 360 G S5"), found: true, payload: { candidates: [PULLUPS, SIZE3, SIZE5] } };
    expect(nextPilotStep([diaper], [{ ...miss, key: termKey("036000566178") }, found], 40)).toMatchObject({ kind: "product", itemId: "S5" });
    const wrong: PilotRow = { key: "item:S5", found: true, payload: { offer: { upc: "036000000001" } } };
    expect(nextPilotStep([diaper], [{ ...miss, key: termKey("036000566178") }, found, wrong], 40)).toBeNull();
  });
  it("ne lit aucune fiche quand le libellé recoupe trop de produits", () => {
    const many: PilotRow = { key: termKey("CARAMEL"), found: true, payload: { candidates: ["a", "b", "c", "d", "e", "f"].map((id) => c(id, `Caramel ${id} candy`, 3.98)) } };
    expect(nextPilotStep([caramel], [miss, many], 40)).toBeNull();
  });
  it("réunit d'abord les résultats des désignations trouvées sur le web, puis réutilise les résultats d'un autre fournisseur sans relire ses fiches rejetées", () => {
    const base: PilotRow[] = [{ ...miss, key: termKey("036000566178") }, { ...miss, key: termKey("HF 360 G S5") }, { key: "match:0036000566178", found: false, payload: { hint_terms: ["Huggies HuggFit 360"] } }];
    expect(nextPilotStep([diaper], base, 40)).toMatchObject({ kind: "search", term: "Huggies HuggFit 360" });
    const hinted: PilotRow = { key: termKey("Huggies HuggFit 360"), found: true, payload: { candidates: [PULLUPS, SIZE3] } };
    const reuse = { ...diaper, knownCandidates: [SIZE5, c("S5B", "Huggies Little Movers HuggFit 360° Baby Diapers, Size 5, 56 Count", 26.98)] };
    expect(nextPilotStep([reuse], [...base, hinted], 40)).toMatchObject({ kind: "product", itemId: "S5" });
    expect(nextPilotStep([reuse], [...base, hinted], 40, { foreignUpc: { S5: "036000000001" } })).toMatchObject({ kind: "product", itemId: "S5B" });
  });
  const yogurt = t("0629025350459");
  const fiche = (fetchedAt: string, extra: Record<string, unknown> = {}): PilotRow => ({ key: "item:Y", found: true, fetchedAt, payload: { offer: { upc: "629025350459", price: 3.67 }, ...extra } });
  it("relit chaque jour le prix d'un produit déjà identifié, sans nouvelle recherche", () => {
    const window = "2026-12-13T11:00:00.000Z";
    expect(nextPilotStep([yogurt], [fiche("2026-12-12T23:15:12.254+00:00")], 100, { refreshBefore: window })).toMatchObject({ kind: "product", itemId: "Y", selection: "refresh" });
    expect(nextPilotStep([yogurt], [fiche("2026-12-13T11:02:00+00:00")], 100, { refreshBefore: window })).toBeNull();
  });
  it("n'insiste pas le même jour après une actualisation échouée et respecte le plafond quotidien", () => {
    const window = "2026-12-13T11:00:00.000Z";
    expect(nextPilotStep([yogurt], [fiche("2026-12-12T23:15:12+00:00", { refresh_attempt_at: "2026-12-13T11:05:00.000Z" })], 100, { refreshBefore: window })).toBeNull();
    expect(nextPilotStep([yogurt], [fiche("2026-12-12T23:15:12+00:00")], 100, { refreshBefore: window, dailyLeft: 0 })).toBeNull();
  });
  it("la fenêtre d'actualisation commence à 6 h, heure de Montréal", () => {
    expect(refreshWindowStart(new Date("2026-12-12T23:40:00Z")).toISOString()).toBe("2026-12-12T11:00:00.000Z");
    expect(refreshWindowStart(new Date("2026-12-13T10:59:00Z")).toISOString()).toBe("2026-12-12T11:00:00.000Z");
    expect(refreshWindowStart(new Date("2026-12-13T11:00:30Z")).toISOString()).toBe("2026-12-13T11:00:00.000Z");
  });
});

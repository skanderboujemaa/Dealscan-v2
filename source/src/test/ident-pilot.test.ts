import { describe, expect, it } from "vitest";
import { autoOutcome, candidateRejections, nextIdentStep, providerGtin, searchTerms, type IdentBinding, requalifyTargets } from "@/lib/ident/ident-pilot";

const base: IdentBinding = { grantId: "11111111-1111-4111-8111-111111111111", userId: "22222222-2222-4222-8222-222222222222", expectedGtin: "00036000566178", storeId: "01203", attempts: [] };
const ID = "33333333-3333-4333-8333-333333333333";
const search = (state: string, candidates: { itemId: string; exactGtin: boolean }[]) => ({ id: ID, operation: "search", state, credits: 1, result: { status: "candidates", candidates } });

describe("identification pilote : prochain appel permis", () => {
  it("commence par une recherche", () => expect(nextIdentStep(base)).toEqual({ operation: "search", named: false }));
  it("ne relance jamais une recherche non réglée", () =>
    expect(nextIdentStep({ ...base, attempts: [search("uncertain", [])] })).toEqual({ operation: null, reason: "search_not_settled" }));
  it("lit la fiche du candidat au code-barres exact", () =>
    expect(nextIdentStep({ ...base, attempts: [search("settled", [{ itemId: "9", exactGtin: false }, { itemId: "123", exactGtin: true }])] })).toEqual({ operation: "detail", itemId: "123" }));
  it("ne lit pas un candidat unique qui ne passe pas le filtre", () =>
    expect(nextIdentStep({ ...base, attempts: [search("settled", [{ itemId: "7", exactGtin: false }])] })).toEqual({ operation: "exhaust", attemptId: ID, of: "search" }));
  it("lit un candidat unique compatible avec la référence", () =>
    expect(nextIdentStep({ ...base, attempts: [search("settled", [{ itemId: "7", exactGtin: false }])] }, { gate: () => [] })).toEqual({ operation: "detail", itemId: "7" }));
  it("s'arrête quand plusieurs candidats restent sans code-barres exact", () =>
    expect(nextIdentStep({ ...base, attempts: [search("settled", [{ itemId: "7", exactGtin: false }, { itemId: "8", exactGtin: false }])] }, { gate: () => [] })).toEqual({ operation: null, reason: "ambiguous_candidates" }));
  it("s'arrête sans candidat", () =>
    expect(nextIdentStep({ ...base, attempts: [search("exhausted", []), search("exhausted", []), search("exhausted", []), search("exhausted", [])] })).toEqual({ operation: null, reason: "search_terms_exhausted" }));
  it("après une recherche vide, passe à une recherche par nom", () => {
    expect(nextIdentStep({ ...base, attempts: [search("settled", [])] })).toEqual({ operation: "exhaust", attemptId: ID, of: "search" });
    expect(nextIdentStep({ ...base, attempts: [search("exhausted", [])] })).toEqual({ operation: "search", named: true });
  });
  it("lit la fiche désignée par la sélection quand plusieurs candidats n'affichent pas de code-barres", () => {
    const attempts = [search("exhausted", []), search("settled", [{ itemId: "7", exactGtin: false }, { itemId: "8", exactGtin: false }])];
    expect(nextIdentStep({ ...base, attempts }, { gate: () => [], pick: () => "8" })).toEqual({ operation: "detail", itemId: "8" });
    expect(nextIdentStep({ ...base, attempts }, { gate: () => [], pick: () => "99" })).toEqual({ operation: null, reason: "ambiguous_candidates" });
  });
  it("ne lit jamais deux fiches", () =>
    expect(nextIdentStep({ ...base, attempts: [search("settled", [{ itemId: "7", exactGtin: true }]), { id: ID, operation: "detail", state: "settled", credits: 1, result: null }] })).toEqual({ operation: null, reason: "detail_not_settled_or_proof_missing" }));
  it("clôt une fiche refusée, ne la relit jamais et passe au candidat suivant", () => {
    const found = search("settled", [{ itemId: "7", exactGtin: false }, { itemId: "8", exactGtin: false }]);
    const refused = { id: "44444444-4444-4444-8444-444444444444", operation: "detail", state: "settled", credits: 1, result: { status: "unconfirmed", rejection: { reasons: ["barcode_mismatch"] } } };
    expect(nextIdentStep({ ...base, attempts: [found, refused] })).toEqual({ operation: "exhaust", attemptId: refused.id, of: "detail" });
    expect(nextIdentStep({ ...base, attempts: [found, { ...refused, state: "exhausted" }] }, { gate: () => [], rejected: ["7"] })).toEqual({ operation: "detail", itemId: "8" });
  });
  it("filtre un candidat avant toute fiche : marque, gamme, variante, taille, quantité, contenance", () => {
    const refs = [{ name: "Huggies Little Movers 360 Pull On Diapers - Size 5 - 56ct", brand: "Huggies" }];
    expect(candidateRejections(refs, "Huggies Little Movers Baby Diapers, Mega colossal pack, Size 5 (27+ lbs), 104 Count")).toEqual(["variant", "count"]);
    expect(candidateRejections(refs, "Huggies Little Movers 360 Pull-On Diapers, Size 5, 56 Count")).toEqual([]);
    expect(candidateRejections(refs, "Huggies Little Movers 360 Pull-On Diapers, Size 4, 56 Count")).toEqual(["size"]);
    expect(candidateRejections(refs, "Pampers Cruisers 360 Diapers Size 5, 56 Count")).toEqual(["brand", "range"]);
    expect(candidateRejections([{ name: "Kefir nature 1 L", brand: "Liberté" }], "Liberté Kefir Nature 500 ml")).toEqual(["content"]);
    expect(candidateRejections([], "Huggies")).toEqual(["no_reference"]);
  });
  it("génère plusieurs termes de recherche, du plus précis au plus large, sans doublon", () => {
    const terms = searchTerms([{ name: "Huggies Little Movers 360 Pull On Diapers - Size 5 - 56ct", brand: "Huggies" }]);
    expect(terms).toEqual(["Huggies Little Movers 360 Pull On Diapers Size 5 56ct", "Huggies little movers pull on diapers 360", "Huggies little movers 360 size 5"]);
  });
  it("autorise une nouvelle recherche après une tentative rapprochée non facturée", () =>
    expect(nextIdentStep({ ...base, attempts: [search("released", [])] })).toEqual({ operation: "search", named: false }));
  it("envoie le code-barres à 12 chiffres", () => expect(providerGtin("00036000566178")).toBe("036000566178"));
});

describe("suite d'un pas automatique", () => {
  it("clôt une ligne terminée et ne la rejoue pas", () => {
    expect(autoOutcome({ status: "identity_candidate" })).toBe("close");
    expect(autoOutcome({ status: "stopped", reason: "search_terms_exhausted" })).toBe("close");
    expect(autoOutcome({ status: "stopped", reason: "ambiguous_candidates" })).toBe("close");
  });
  it("arrête tout sans nouvel appel sur une facturation incertaine ou une réservation refusée", () => {
    for (const status of ["uncertain", "blocked", "blocked_after_billing", "balance_unavailable", "unavailable", undefined]) expect(autoOutcome({ status })).toBe("halt");
    expect(autoOutcome({ status: "stopped", reason: "search_not_settled" })).toBe("halt");
  });
  it("poursuit la même ligne après une recherche ou une fiche refusée", () => {
    for (const status of ["candidates", "unconfirmed"]) expect(autoOutcome({ status })).toBe("continue");
  });
});

describe("requalifyTargets", () => {
  const rows = [
    { id: "a", product_id: "p1", merchant_id: "m1" },
    { id: "b", product_id: "p1", merchant_id: "m1" },
    { id: "c", product_id: "p2", merchant_id: "m1" },
    { id: "d", product_id: "p1", merchant_id: "m2" },
  ];
  it("présente une seule ligne surveillée par correspondance mise en doute", () => {
    const out = requalifyTargets(rows, [{ product_id: "p1", merchant_id: "m1" }, { product_id: "p1", merchant_id: "m1" }], new Set(["b", "c", "d"]));
    expect(out).toEqual([{ item: "b", productId: "p1", merchantId: "m1" }]);
  });
  it("ne présente rien sans surveillance ni pour une autre enseigne", () => {
    expect(requalifyTargets(rows, [{ product_id: "p2", merchant_id: "m1" }], new Set(["a"]))).toEqual([]);
    expect(requalifyTargets(rows, [{ product_id: "p1", merchant_id: "m3" }], new Set(["a", "b", "d"]))).toEqual([]);
    expect(requalifyTargets(rows, [], new Set(["a"]))).toEqual([]);
  });
});

// X1 0026: preserve reservations and never close on an uncertain detail.
describe("X1 economic fail-closed", () => {
  for (const state of ["reserved", "uncertain", "settled"]) it(`halts without proof: ${state}`, () => {
    const next = nextIdentStep({ ...base, attempts: [{ id: ID, operation: "detail", state, credits: 1, result: null }] });
    expect(next).toEqual({ operation: null, reason: "detail_not_settled_or_proof_missing" });
    expect(autoOutcome({ status: "stopped", reason: next.operation === null ? next.reason : undefined })).toBe("halt");
  });
});

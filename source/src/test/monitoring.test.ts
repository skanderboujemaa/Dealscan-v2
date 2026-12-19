import { describe, expect, it } from "vitest";
import { checkoutFee, storedLineKind } from "@/lib/checkout-fees";
import { quantitiesProvenByItemCount } from "@/lib/receipt-engine";
import { abbreviationCover, creditGate, nextPilotStep, selectNamed, type PilotStep, type PilotTarget } from "@/lib/search-provider";
import { creditForecast, monitorStatus, type MonitorFacts } from "@/lib/watch-status";

describe("frais de caisse", () => {
  it.each(["SAC", "Sacs", "SAC PLASTIQUE", "PLASTIC BAG", "BAG FEE", "Sac réutilisable", "FRAIS DE LIVRAISON", "DELIVERY FEE", "Frais de service", "CONSIGNE", "BOTTLE DEPOSIT", "TPS 5,0000 %"])("exclut « %s »", (label) => {
    expect(checkoutFee(label)).not.toBeNull();
  });
  it.each(["SAC A DOS", "SAC A MAIN", "SAC POUBELLE", "SACS A ORDURES", "HANDBAG", "BACKPACK", "GARBAGE BAGS", "CARAMEL", "LEVTMTLVF", "HF 360 G S5"])("garde le produit « %s »", (label) => {
    expect(checkoutFee(label)).toBeNull();
  });
  it("ne reclasse qu'une ligne lue comme produit", () => {
    expect(storedLineKind("product", "SAC")).toBe("fee");
    expect(storedLineKind("product", "SAC A DOS")).toBe("product");
    expect(storedLineKind("other", "SAC")).toBe("other");
  });
  it("le sac reste compté parmi les articles vendus, sans recevoir de quantité", () => {
    const lines = [1, 2, 3].map((n) => ({ lineNumber: n, kind: n === 3 ? "fee" : "product", quantity: null, hasAmount: true }));
    expect([...quantitiesProvenByItemCount(lines, "# ARTICLES VENDUS 3")]).toEqual([1, 2]);
    expect(quantitiesProvenByItemCount(lines, "# ARTICLES VENDUS 2").size).toBe(0);
  });
});

describe("désignation d'une base de codes-barres", () => {
  const candidates = [
    { itemId: "A", productId: null, title: "Werther's Original Caramel Hard Candy 135g", price: 3.98 },
    { itemId: "B", productId: null, title: "Toffifee Hazelnut In Caramel With Creamy Nougat And Chocolate Candy 400g", price: 3.98 },
    { itemId: "C", productId: null, title: "Toffifee Hazelnut In Caramel With Creamy Nougat And Chocolate Candy 123g", price: 9.99 },
  ];
  const names = ["Toffifee Hazelnut In Caramel With Creamy Nougat And Chocolate Candy 123g"];
  it("choisit la fiche de même désignation et de même format, quel que soit le prix", () => {
    expect(selectNamed("CARAMEL", names, candidates, {})?.itemId).toBe("C");
  });
  it("ne repropose jamais une fiche déjà écartée et ne choisit rien sans désignation", () => {
    expect(selectNamed("CARAMEL", names, candidates, { C: "000" })).toBeNull();
    expect(selectNamed("CARAMEL", [], candidates, {})).toBeNull();
  });
  it("une désignation courte doit expliquer le libellé abrégé du ticket", () => {
    const meats = [{ itemId: "S", productId: null, title: "Schneiders Smoked Meat 175 g", price: null }, { itemId: "L", productId: null, title: "Levitts Montreal Smoked Meat", price: null }];
    expect(abbreviationCover("LEVTMTLVF", "Levitts Montreal Smoked Meat")).toBeGreaterThanOrEqual(0.6);
    expect(selectNamed("LEVTMTLVF", ["Smoked meat"], meats, {})?.itemId).toBe("L");
  });
  it("cherche la désignation chez l'enseigne avant toute recherche web payante", () => {
    const target: PilotTarget = { gtin: "0072799018849", receiptCode: "072799018840", status: "candidate", brand: null, name: null, quantityLabel: null, store: "1203",
      exactTerm: "web 072799018849", label: "CARAMEL", dbNames: names, hints: ["toffifee hazelnut caramel creamy nougat chocolate"] };
    const step = nextPilotStep([target], [], 100);
    expect(step).toMatchObject({ kind: "search", term: "toffifee hazelnut caramel creamy nougat chocolate" });
  });
});

describe("crédits réels", () => {
  const refresh = { kind: "product", selection: "refresh" } as PilotStep;
  const identify = { kind: "search" } as PilotStep;
  it("l'actualisation quotidienne passe avant l'identification", () => {
    expect(creditGate(refresh, 2, 10, 10)).toBe("ok");
    expect(creditGate(identify, 1, 10, 10)).toBe("reserved_for_refresh");
    expect(creditGate(identify, 1, 14, 10)).toBe("ok");
  });
  it("aucune requête sans solde suffisant ou connu", () => {
    expect(creditGate(refresh, 2, 1, 0)).toBe("insufficient_credits");
    expect(creditGate(refresh, 2, null, 0)).toBe("balance_unknown");
  });
  it("calcule l'autonomie", () => {
    expect(creditForecast(14, 5, 2)).toMatchObject({ refreshCost: 10, monthlyCost: 300, daysLeft: 1, warning: true });
  });
});

describe("statut réel de surveillance", () => {
  const base: MonitorFacts = { watchStatus: "watching", watchUntil: "2027-01-08", today: "2026-12-13", hasPrice: true, drop: false, readInWindow: false, refreshFailed: false, refreshFunded: false, providerAvailable: true, identificationFunded: true };
  it("n'est jamais active sans vérification possible", () => {
    expect(monitorStatus(base)).toBe("suspended_credits");
    expect(monitorStatus({ ...base, refreshFunded: true })).toBe("active");
    expect(monitorStatus({ ...base, readInWindow: true })).toBe("active");
    expect(monitorStatus({ ...base, refreshFailed: true, refreshFunded: true })).toBe("refresh_failed");
  });
  it("distingue baisse, identification, source et expiration", () => {
    expect(monitorStatus({ ...base, drop: true })).toBe("drop");
    expect(monitorStatus({ ...base, hasPrice: false })).toBe("identifying");
    expect(monitorStatus({ ...base, hasPrice: false, identificationFunded: false })).toBe("suspended_credits");
    expect(monitorStatus({ ...base, hasPrice: false, providerAvailable: false })).toBe("source_unavailable");
    expect(monitorStatus({ ...base, watchUntil: "2026-12-01" })).toBe("expired");
  });
});

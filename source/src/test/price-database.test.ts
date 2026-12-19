import { describe, expect, it } from "vitest";
import { shouldSignal, ticketObservationKind, unitPriceOf } from "@/lib/price-database";

const w = { price_context_id: "c1", identity_confirmed: true, purchase_date: "2026-12-01", watch_until: "2026-12-31", paid_unit_price: 5.99, status: "watching" };
const o = { price_context_id: "c1", identity_confirmed: true, observed_on: "2026-12-10", unit_price: 4.99, currency: "CAD" };

describe("Knowledge & Price Database", () => {
  it("un prix plus bas, même produit, contexte complet → signal", () => expect(shouldSignal(w, o, true, "CAD")).toBe(true));
  it("contexte incomplet → aucun signal (observation conservée)", () => expect(shouldSignal(w, o, false, "CAD")).toBe(false));
  it("produit non strictement identique → aucun signal", () => {
    expect(shouldSignal({ ...w, identity_confirmed: false }, o, true, "CAD")).toBe(false);
    expect(shouldSignal(w, { ...o, price_context_id: "c2" }, true, "CAD")).toBe(false);
  });
  it("son propre achat ou un prix égal ne crée pas de signal", () => {
    expect(shouldSignal(w, { ...o, observed_on: "2026-12-01" }, true, "CAD")).toBe(false);
    expect(shouldSignal(w, { ...o, unit_price: 5.99 }, true, "CAD")).toBe(false);
  });
  it("un prix de ticket reste « paid », prix unitaire = total / quantité", () => {
    expect(ticketObservationKind()).toBe("paid");
    expect(unitPriceOf({ unit_price: null, total_price: 10, quantity: 2 })).toBe(5);
  });
});

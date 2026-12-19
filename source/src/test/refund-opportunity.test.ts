import { describe, expect, it } from "vitest";
import { assessOnlineDrop, checkDeclaredRefund, checkRefundCorrection, declaredRefundCents, ficheWalletEntries, nextHistory, pushStatusFor } from "@/lib/refund-opportunity";
import { quantitiesProvenByItemCount } from "@/lib/receipt-engine";
import { assessEligibility } from "@/lib/price-verify";
import { computeWalletSummary } from "@/lib/wallet";
import type { PolicyData } from "@/lib/policy-schema";

// Politique Walmart telle qu'importée : magasin, 30 jours, admissibilité automatique désactivée.
const walmart = { id: "DPL-CA-WALMART", merchant: "Walmart", country: "CA", currency: "CAD", version: 1, post_purchase: true, days: 30, start: "purchase",
  channels: ["store"], own_price: true, policy_status: "confirmed_with_review", automatic_eligibility_enabled: false,
  exclusions: ["Liquidation"], conditions: ["Reçu Walmart"] } as PolicyData;
const drop = { purchase_date: "2026-12-09", paid_unit_price: 32.98, quantity: null, channel: "in_store", prior_refunds: 0, price: 26.98, observed_on: "2026-12-13", localized: true, same_merchant: true };

describe("Opportunité issue d'une baisse en ligne", () => {
  it("32,98 $ payés, 26,98 $ relevés au magasin du ticket : 6,00 $ potentiels, à confirmer en magasin", () => {
    const r = assessOnlineDrop(walmart, drop);
    expect(r.open).toBe(true);
    expect(r.amount).toBe(6);
    expect(r.reasons).toEqual(expect.arrayContaining(["online_price_to_confirm_in_store", "quantity_unknown", "automatic_eligibility_disabled"]));
  });
  it("aucune opportunité : autre magasin, délai dépassé, prix non inférieur, politique inconnue", () => {
    expect(assessOnlineDrop(walmart, { ...drop, localized: false }).open).toBe(false);
    expect(assessOnlineDrop(walmart, { ...drop, observed_on: "2027-01-09" }).open).toBe(false);
    expect(assessOnlineDrop(walmart, { ...drop, price: 32.98 }).open).toBe(false);
    expect(assessOnlineDrop(null, drop).open).toBe(false);
  });
  it("canal inconnu : jamais supposé, signalé à confirmer", () => {
    expect(assessOnlineDrop(walmart, { ...drop, channel: null }).reasons).toContain("channel_unconfirmed");
  });
  it("un achat en magasin (in_store) est couvert par une politique « store »", () => {
    const r = assessEligibility(walmart, { purchase_date: "2026-12-09", paid_unit_price: 32.98, quantity: 1, channel: "in_store", prior_refunds: 0, excluded: null, same_merchant: true }, 26.98, "2026-12-13");
    expect(r.reasons).not.toContain("channel_not_covered");
    expect(r.amount).toBe(6);
  });
  it("un prix relevé chez une autre enseigne n'ouvre aucune opportunité", () => {
    expect(assessOnlineDrop(walmart, { ...drop, same_merchant: false }).open).toBe(false);
  });
  it("quantité lue : le montant tient compte de la quantité réellement achetée", () => {
    const r = assessOnlineDrop(walmart, { ...drop, paid_unit_price: 3.97, price: 2.97, quantity: 3 });
    expect(r.amount).toBe(3);
    expect(r.reasons).not.toContain("quantity_unknown");
  });
  it("quantité prouvée par le ticket seulement quand le nombre d'articles imprimé correspond aux lignes", () => {
    const line = (lineNumber: number, quantity: number | null = null) => ({ lineNumber, kind: "product", quantity, hasAmount: true });
    expect([...quantitiesProvenByItemCount([line(1), line(2), line(3)], "# ARTICLES VENDUS 3")]).toEqual([1, 2, 3]);
    expect([...quantitiesProvenByItemCount([line(1), line(2, 2)], "ITEMS SOLD 3")]).toEqual([1]);
    expect(quantitiesProvenByItemCount([line(1), line(2)], "# ARTICLES VENDUS 3").size).toBe(0); // une ligne compte plusieurs unités : inconnu
    expect(quantitiesProvenByItemCount([line(1), line(2)], "TOTAL 12,00 $").size).toBe(0); // aucun nombre imprimé : inconnu
  });
  it("le prix remonte puis rebaisse : l'historique garde tout, un prix inchangé n'ajoute rien", () => {
    let h = nextHistory([], null, { price: 26.98, amount: 6 }, "t1");
    h = nextHistory(h, { status: "to_confirm_in_store", price: 26.98 }, { price: 26.98, amount: 6 }, "t2");
    expect(h).toHaveLength(1);
    h = nextHistory(h, { status: "to_confirm_in_store", price: 26.98 }, null, "t3");
    h = nextHistory(h, { status: "ended", price: 26.98 }, { price: 24.98, amount: 8 }, "t4");
    expect(h.map((e) => e.event)).toEqual(["opened", "ended", "reopened"]);
  });
  it("push : jamais en attente d'envoi si l'utilisateur a désactivé les notifications", () => {
    expect(pushStatusFor(false, true)).toBe("disabled_by_user");
    expect(pushStatusFor(true, false)).toBe("awaiting_provider");
  });
});

describe("Remboursement déclaré reçu par l'utilisateur", () => {
  const fiche = { status: "to_confirm_in_store", paid: 32.98, quantity: 1, receiptTotal: 57.12 };
  it("le montant confirmé ou modifié par l'utilisateur est retenu", () => {
    expect(checkDeclaredRefund(fiche, 6)).toEqual({ ok: true, amount: 6 });
    expect(checkDeclaredRefund(fiche, 6.9)).toEqual({ ok: true, amount: 6.9 });
  });
  it("une fiche déjà remboursée ne peut pas être confirmée une seconde fois", () => {
    expect(checkDeclaredRefund({ ...fiche, status: "refunded" }, 6)).toMatchObject({ ok: false, reason: "already_refunded" });
  });
  it("montant nul, négatif ou supérieur au total du ticket : refusé", () => {
    expect(checkDeclaredRefund(fiche, 0).ok).toBe(false);
    expect(checkDeclaredRefund(fiche, -1).ok).toBe(false);
    expect(checkDeclaredRefund(fiche, 57.13)).toMatchObject({ ok: false, reason: "amount_too_high" });
  });
  it("Wallet : seule une fiche remboursée compte, une fois, pour le montant reçu ; une fiche en attente ne compte pas", () => {
    expect(declaredRefundCents([{ status: "refunded", received_amount: 6 }, { status: "to_confirm_in_store", received_amount: null }, { status: "ended", received_amount: null }])).toBe(600);
  });
});

describe("Correction d'un remboursement confirmé", () => {
  const fiche = { status: "refunded", paid: 32.98, quantity: 1, receiptTotal: 57.12 };
  it("le montant corrigé (taxes comprises) est accepté sur une fiche remboursée", () => {
    expect(checkRefundCorrection(fiche, 6.9)).toEqual({ ok: true, amount: 6.9 });
  });
  it("une fiche en attente ne peut pas être corrigée ; montant nul ou supérieur au ticket refusé", () => {
    expect(checkRefundCorrection({ ...fiche, status: "to_confirm_in_store" }, 6.9)).toMatchObject({ ok: false, reason: "not_refunded" });
    expect(checkRefundCorrection(fiche, 0).ok).toBe(false);
    expect(checkRefundCorrection(fiche, 60)).toMatchObject({ ok: false, reason: "amount_too_high" });
  });
  it("le montant corrigé remplace l'ancien dans le Wallet, il ne s'y ajoute pas", () => {
    expect(declaredRefundCents([{ status: "refunded", received_amount: 6.9 }])).toBe(690);
  });
});

describe("Montant potentiel restant du Wallet", () => {
  const open = { watch_id: "w1", status: "to_confirm_in_store", potential_amount: 6, received_amount: null };
  it("une fiche à confirmer en magasin entre dans le potentiel, jamais dans le reçu", () => {
    const s = computeWalletSummary(ficheWalletEntries([open], new Set()));
    expect(s.potentialCents).toBe(600);
    expect(s.toConfirmCents).toBe(600);
    expect(s.receivedCents).toBe(0);
  });
  it("une fiche dont l'achat a déjà une demande n'est pas comptée une seconde fois ; une fiche close ne compte pas", () => {
    expect(ficheWalletEntries([open, { ...open, watch_id: "w2", status: "ended" }], new Set(["w1"]))).toEqual([]);
  });
  it("après confirmation : le montant quitte le potentiel et devient reçu, une seule fois", () => {
    const s = computeWalletSummary(ficheWalletEntries([{ ...open, status: "refunded", received_amount: 6.9 }], new Set()));
    expect(s.potentialCents).toBe(0);
    expect(s.receivedCents).toBe(690);
  });
});

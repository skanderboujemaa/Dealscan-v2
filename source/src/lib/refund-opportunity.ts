// Opportunité de remboursement issue d'une baisse en ligne : règles pures (aucune I/O).
// Le prix en ligne n'est pas un prix vérifié en rayon : l'opportunité reste toujours « à confirmer en magasin ».
import type { PolicyData } from "./policy-schema";
import { assessEligibility } from "./price-verify";
import type { PurchaseFacts } from "./special-rules";

export const OPPORTUNITY_TITLE = "Remboursement potentiel — À confirmer en magasin";

export const REASON_LABELS: Record<string, string> = {
  online_price_to_confirm_in_store: "Le prix relevé est le prix en ligne du magasin : à confirmer en magasin",
  quantity_unknown: "Quantité non lue sur le ticket : montant minimal calculé pour une unité, à vérifier",
  channel_unconfirmed: "Canal d'achat non confirmé",
  prior_refunds_unknown: "Remboursements antérieurs inconnus",
  exclusions_unconfirmed: "Exclusions de la politique à vérifier",
  conditions_to_present: "Conditions de la politique à présenter",
  automatic_eligibility_disabled: "Admissibilité automatique non activée pour cette enseigne",
  unknown_rule: "Règle de la politique non reconnue : à confirmer",
  policy_needs_review: "Politique à confirmer en magasin",
  member_status_unknown: "Statut de membre inconnu : délai membre à confirmer",
  electronics_unknown: "Catégorie électronique inconnue : délai électronique à confirmer",
  sale_purchase_unknown: "Achat soldé ou non inconnu : délai à confirmer",
  special_windows_conflict: "Délais particuliers en conflit : à confirmer",
  competitor_window_unknown: "Délai de la garantie concurrentielle à confirmer",
  competitor_conditions_to_present: "Conditions de la garantie concurrentielle à présenter",
  competitor_bonus_not_computed: "Bonus de la garantie concurrentielle non calculé : à confirmer",
  adjustment_count_unknown: "Nombre d'ajustements déjà obtenus inconnu",
  max_adjustments_reached: "Nombre maximal d'ajustements atteint",
  region_unknown: "Province de l'achat inconnue : à confirmer",
  region_excluded: "Province exclue par la politique",
};

export type OnlineDropInput = {
  purchase_date: string; paid_unit_price: number; quantity: number | null;
  /** Canal réel de l'achat ; null = inconnu (jamais supposé). */
  channel: string | null; prior_refunds: number | null;
  price: number; observed_on: string;
  /** Le prix vient-il du magasin du ticket ? Sinon aucune opportunité. */
  localized: boolean;
  /** Le prix vient-il du site de l'enseigne de l'achat ? Sinon aucune opportunité (prix d'une autre enseigne non traité). */
  same_merchant: boolean;
  /** Faits pour les règles spéciales CA V4 (ajustements, membre, région…) ; absents = inconnus. */
  facts?: PurchaseFacts;
};

export type HistoryEntry = { at: string; event: "opened" | "price_changed" | "ended" | "reopened" | "refunded" | "corrected"; price: number | null; amount: number | null };

/** Historique d'une opportunité : chaque baisse, changement de prix et clôture est conservé ; rien n'est jamais effacé. */
export function nextHistory(history: readonly HistoryEntry[], previous: { status: string; price: number } | null, current: { price: number; amount: number } | null, at: string): HistoryEntry[] {
  if (!current) return previous?.status === "to_confirm_in_store" ? [...history, { at, event: "ended", price: null, amount: null }] : [...history];
  const entry = (event: HistoryEntry["event"]): HistoryEntry[] => [...history, { at, event, price: current.price, amount: current.amount }];
  if (!previous) return entry("opened");
  if (previous.status !== "to_confirm_in_store") return entry("reopened");
  return Math.round(previous.price * 100) === Math.round(current.price * 100) ? [...history] : entry("price_changed");
}

/** État d'envoi push d'une notification : rien n'est envoyé tant qu'aucun service d'envoi n'est configuré. */
export function pushStatusFor(userAllows: boolean, providerConfigured: boolean) {
  return !userAllows ? "disabled_by_user" : providerConfigured ? "pending" : "awaiting_provider";
}

/** Décide si une baisse en ligne ouvre une opportunité, selon la politique existante. Jamais « admissible » d'office. */
export function assessOnlineDrop(policy: PolicyData | null, d: OnlineDropInput) {
  if (!d.same_merchant) return { open: false as const, reasons: ["price_from_other_merchant"], amount: 0 };
  if (!d.localized) return { open: false as const, reasons: ["price_not_from_ticket_store"], amount: 0 };
  const channel = d.channel ?? policy?.channels?.[0] ?? "";
  const base = assessEligibility(policy, {
    purchase_date: d.purchase_date, paid_unit_price: d.paid_unit_price, quantity: d.quantity ?? 1, channel,
    prior_refunds: d.prior_refunds, excluded: null, same_merchant: true, ...(d.facts ? { facts: d.facts } : {}),
  }, d.price, d.observed_on);
  if ((base.status !== "eligible" && base.status !== "to_confirm") || base.amount <= 0) return { open: false as const, reasons: base.reasons, amount: 0 };
  const reasons = ["online_price_to_confirm_in_store", ...(d.quantity == null ? ["quantity_unknown"] : []), ...(d.channel == null ? ["channel_unconfirmed"] : []), ...base.reasons];
  return { open: true as const, reasons, amount: base.amount };
}

export const REFUNDED_STATUS = "refunded";
const cents = (n: number) => Math.round(n * 100);
/** Remboursement déclaré par l'utilisateur : une seule fois par fiche, montant positif, jamais supérieur au total du ticket
 * (à défaut : prix payé × quantité, taxes comprises). Le montant retenu est celui que l'utilisateur dit avoir reçu. */
export function checkDeclaredRefund(o: { status: string; paid: number; quantity: number | null; receiptTotal: number | null }, amount: number) {
  if (o.status === REFUNDED_STATUS) return { ok: false as const, reason: "already_refunded" as const };
  return checkReceivedAmount(o, amount);
}
/** Correction d'un remboursement déjà confirmé (ex. taxes) : seulement sur une fiche remboursée ; le montant corrigé remplace l'ancien, il ne s'y ajoute jamais. */
export function checkRefundCorrection(o: { status: string; paid: number; quantity: number | null; receiptTotal: number | null }, amount: number) {
  if (o.status !== REFUNDED_STATUS) return { ok: false as const, reason: "not_refunded" as const };
  return checkReceivedAmount(o, amount);
}
function checkReceivedAmount(o: { paid: number; quantity: number | null; receiptTotal: number | null }, amount: number) {
  if (!Number.isFinite(amount) || cents(amount) <= 0) return { ok: false as const, reason: "invalid_amount" as const };
  const max = o.receiptTotal ?? o.paid * (o.quantity ?? 1) * 1.15;
  if (cents(amount) > cents(max)) return { ok: false as const, reason: "amount_too_high" as const, max: cents(max) / 100 };
  return { ok: true as const, amount: cents(amount) / 100 };
}
/** Part du Wallet venant des fiches : seule une fiche déclarée remboursée compte, une fois, pour le montant reçu. */
export function declaredRefundCents(fiches: readonly { status: string; received_amount: number | null }[]) {
  return fiches.reduce((a, f) => a + (f.status === REFUNDED_STATUS && f.received_amount != null ? Math.max(0, cents(Number(f.received_amount))) : 0), 0);
}

/** Part du Wallet venant des fiches, sans double comptage : une fiche remboursée compte comme reçue (montant déclaré) ;
 * une fiche ouverte compte comme potentiel « à confirmer », sauf si une demande existe déjà pour le même achat ;
 * une fiche close ne compte pas. Un potentiel n'alimente jamais le reçu. */
export function ficheWalletEntries(fiches: readonly { watch_id: string; status: string; potential_amount: number; received_amount: number | null }[], claimedWatchIds: ReadonlySet<string>) {
  const out: { status: "refund_received" | "potential_to_confirm"; amountCents: number }[] = [];
  for (const f of fiches) {
    if (f.status === REFUNDED_STATUS) { const a = declaredRefundCents([f]); if (a > 0) out.push({ status: "refund_received", amountCents: a }); }
    else if (f.status === "to_confirm_in_store" && !claimedWatchIds.has(f.watch_id)) out.push({ status: "potential_to_confirm", amountCents: Math.max(0, cents(Number(f.potential_amount))) });
  }
  return out;
}

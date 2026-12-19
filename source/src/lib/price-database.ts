// Knowledge & Price Database : règles pures (aucune I/O).
export type ObservationKind = "paid" | "advertised" | "verified";
const cents = (n: number) => Math.round(n * 100);

/** Prix unitaire : prix unitaire imprimé, sinon total / quantité. */
export function unitPriceOf(i: { unit_price: number | null; total_price: number | null; quantity: number | null }): number | null {
  if (i.unit_price != null && i.unit_price > 0) return i.unit_price;
  if (i.total_price != null && i.total_price > 0) return i.total_price / (i.quantity && i.quantity > 0 ? i.quantity : 1);
  return null;
}

/** Un prix lu sur un ticket est toujours « paid » : jamais un prix vérifié. */
export function ticketObservationKind(): ObservationKind { return "paid"; }

export function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
}

type W = { price_context_id: string | null; identity_confirmed: boolean; purchase_date: string; watch_until: string; paid_unit_price: number; status: string };
type O = { price_context_id: string | null; identity_confirmed: boolean; observed_on: string; unit_price: number; currency: string };

/** Signal seulement pour un produit strictement identique (identité confirmée des deux côtés),
 * dans le même contexte complet, observé après l'achat et pendant la surveillance, à un prix unitaire inférieur. */
export function shouldSignal(w: W, o: O, contextComplete: boolean, watchCurrency: string) {
  return contextComplete && w.status === "watching" && !!w.price_context_id && w.price_context_id === o.price_context_id
    && w.identity_confirmed && o.identity_confirmed && o.currency === watchCurrency
    && o.observed_on > w.purchase_date && o.observed_on <= w.watch_until
    && cents(o.unit_price) < cents(w.paid_unit_price);
}

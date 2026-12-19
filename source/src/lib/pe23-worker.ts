/** Pure orchestration. No database or network dependency; injected ports are the only effect boundary. */
export type NativeTask = { id: string; provider: string; item_id: string; gtin: string; store: string | null; attempts: number; cost: number };
export type NativeReading = { billingKnown: boolean; credits: number; offer: { itemId: string; upc: string | null; returnedStore: string | null; channel?: string | null; seller: string | null; currency: string | null; price: number | null; inStock: boolean | null } | null };
export type NativePort = {
  dispatch(t: NativeTask): Promise<boolean>;
  cancelUnsent(t: NativeTask): Promise<boolean>;
  readOnce(t: NativeTask): Promise<NativeReading>;
  settle(t: NativeTask, credits: number | null, known: boolean): Promise<boolean>;
};
export type NativeOutcome = { status: 'blocked'|'uncertain'|'settled'; qualification: 'none'|'rejected'|'candidate_only'; credits: number | null };
const gtin = (v: string|null) => typeof v === 'string' && /^[0-9]{8,14}$/.test(v) && /[1-9]/.test(v) ? v.replace(/^0+/, '') : null;
/** Price channel and seller are independently checked. Never publish or return the raw response. */
export function qualifyReading(t: NativeTask, r: NativeReading): 'rejected'|'candidate_only' {
  const o = r?.offer;
  return (t.provider === 'scavio_walmart_ca' || t.provider === 'bluecart_walmart_ca') && o && o.itemId === t.item_id && gtin(t.gtin) !== null && gtin(o.upc) === gtin(t.gtin) && t.store !== null && o.returnedStore === t.store && o.channel === 'online' && o.currency === 'CAD' && ['walmart','walmart canada','walmart.ca'].includes((typeof o.seller === 'string' ? o.seller : '').trim().toLowerCase()) && o.inStock === true && o.price !== null && Number.isFinite(o.price) && o.price > 0 ? 'candidate_only' : 'rejected';
}
export async function runNativeTask(t: NativeTask, port: NativePort): Promise<NativeOutcome> {
  // A lost RPC response is ambiguous: never dispatch nor retry, let the reservation remain visible.
  let permitted: boolean;
  try { permitted = await port.dispatch(t); } catch { return { status:'uncertain', qualification:'none', credits:null }; }
  if (permitted !== true) { if (permitted !== false) return { status:'uncertain', qualification:'none', credits:null }; try { if ((await port.cancelUnsent(t)) !== true) return { status:'uncertain', qualification:'none', credits:null }; } catch { return { status:'uncertain', qualification:'none', credits:null }; } return { status:'blocked', qualification:'none', credits:null }; }
  let r: NativeReading;
  try { r = await port.readOnce(t); }
  catch { try { await port.settle(t,null,false); } catch { /* preserve uncertainty */ } return { status:'uncertain', qualification:'none', credits:null }; }
  const known = r?.billingKnown === true && Number.isFinite(r.credits) && r.credits >= 0;
  const credits = known ? r.credits : null;
  let settled = false;
  try { settled = (await port.settle(t,credits,known)) === true; } catch { /* never retry a paid read */ }
  if (!known || !settled) return { status:'uncertain', qualification:'none', credits:null };
  // Record the actual charge even when it exceeds the reservation; do not use that price.
  const withinReservation = typeof t.cost === 'number' && Number.isFinite(t.cost) && t.cost > 0 && credits !== null && credits <= t.cost;
  return { status:'settled', qualification:withinReservation ? qualifyReading(t,r) : 'rejected', credits };
}
/** Temporary closure of known paths outside the native queue. Not a substitute for an exhaustive audit. */
export function legacyProviderPathBlocked(): boolean { return true; }

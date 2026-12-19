// Pure rules for server-validated events. A proposed call is never a reservation.
import { classifyReceiptCode, exactCatalogGtin, isValidGtin } from "../product-identity.ts";

export const validBarcode = (value: unknown): value is string =>
  typeof value === "string" && !/^0+$/.test(value) && isValidGtin(value);
export function sameCode(a: unknown,b: unknown) {
  return validBarcode(a) && validBarcode(b) && exactCatalogGtin(a,b);
}
export function storeKey(v: unknown) {
  return typeof v === "string" && /^\d{1,30}$/.test(v) && !/^0+$/.test(v)
    ? v.replace(/^0+/,"") : null;
}
export function sameStore(a: unknown,b: unknown) {
  const x=storeKey(a);
  return x!==null && x===storeKey(b);
}
export function matchesZone(zone: unknown,store: unknown) {
  return typeof zone === "string" && zone.startsWith("store:") && sameStore(zone.slice(6),store);
}
export function malformedSearch(result: unknown) {
  const r=result as {status?:unknown,rejection?:{reasons?:unknown}}|null;
  const reasons=r?.rejection?.reasons;
  return r?.status==="provider_failure" && Array.isArray(reasons) && reasons.length===1
    && reasons[0]==="search_results_missing_or_invalid";
}
// Only the initial barcode search has this fallback. Never loop on a broken provider.
export function permitNameFallback(attempt:{state:string,operation:string,result:unknown},exhausted:number) {
  return attempt.operation==="search" && attempt.state==="settled" && exhausted===0 &&
    malformedSearch(attempt.result) && !(attempt.result as {term?:unknown}).term;
}
export type Line={id:string,code:string,label:string,cents:number,qty:number};
export function targets(lines:Line[]) {
  const grouped=new Map<string,{key:string,lines:Line[],codes:string[],kind:string}>();
  const ids=new Set<string>();
  for(const l of lines) {
    if(!l.id || ids.has(l.id) || !Number.isSafeInteger(l.cents) || l.cents<0 ||
       !Number.isSafeInteger(l.qty) || l.qty<=0) throw Error("invalid_line");
    ids.add(l.id);
    const c=classifyReceiptCode(l.code);
    const codes=c.gtinCandidates.filter(validBarcode);
    const key=JSON.stringify([codes.length?c.aliasKey:l.id,l.label.trim().toUpperCase()]);
    const group=grouped.get(key)??{key,lines:[] as Line[],codes,kind:c.kind};
    group.lines.push(l);
    grouped.set(key,group);
  }
  return [...grouped.values()];
}

// Prefer a unique catalogue hit. A hint only affects order, never proof.
export function chooseHypothesis(tried:unknown,known:ReadonlySet<string>,hints:ReadonlySet<string>) {
  const codes=[...new Set(Array.isArray(tried)?tried.filter((g):g is string=>validBarcode(g)&&g.length===13):[])];
  for(const index of [known,hints]){
    const hits=codes.filter(g=>index.has(g));
    if(hits.length>1)return null;
    if(hits.length===1)return hits[0]!;
  }
  return codes[0]??null;
}
export function nextTerm(terms:string[],tried:string[]) {
  const key=(s:string)=>s.trim().normalize("NFKC").toLowerCase().replace(/\s+/g," ");
  const seen=new Set(tried.map(key));
  return terms.find(t=>t.trim() && t.length<=120 && !seen.has(key(t)))??null;
}

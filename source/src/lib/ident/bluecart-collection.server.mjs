import { canonicalGtin } from './bluecart-identification.server.mjs';
const id = v => (typeof v==='number' && Number.isSafeInteger(v) && v>=0 ? String(v) : typeof v==='string' && /^\d{1,30}$/.test(v) ? v : null);
const store = v => id(v)?.replace(/^0+(?=\d)/,'') ?? null;
const title = v => typeof v==='string' ? v.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase() : '';
const uuid = v => typeof v==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export function isCollectionBinding(t) {
  return !!t && t.status==='dispatched' && uuid(t.taskId) && uuid(t.contextId) && t.attempt===1 && id(t.itemId)!==null && canonicalGtin(t.gtin)!==null && /[1-9]/.test(t.gtin) && store(t.store)!==null && store(t.store)!=='0' && t.zoneKey===`store:${t.store}` && !!title(t.title) && typeof t.variantKey==='string' && !!t.variantKey.trim() && typeof t.worker==='string' && !!t.worker.trim();
}
/** Independent current title and exact barcode are compared with a trusted stored merchant mapping.
 * Never infer location from the requested store, item from the request, or currency from domain. */
export function qualifyCollection(t, body, fetchedAt) {
  const reasons=[]; const p=body?.product; const b=p?.buybox_winner??body?.buybox_winner;
  const loc=body?.location_info??body?.request_metadata?.location;
  if(!isCollectionBinding(t)) reasons.push('binding_invalid');
  if(body?.request_info?.success!==true) reasons.push('provider_failure');
  if(body?.request_parameters?.walmart_domain!=='walmart.ca') reasons.push('market_unconfirmed');
  if(!p || id(p.item_id)!==id(t?.itemId)) reasons.push('item_mismatch');
  if(!canonicalGtin(p?.upc)||canonicalGtin(p?.upc)!==canonicalGtin(t?.gtin)) reasons.push('barcode_mismatch');
  if(!title(p?.title)||title(p?.title)!==title(t?.title)) reasons.push('variant_unconfirmed');
  const returned=store(loc?.store_id??loc?.store?.id);
  if(!returned||returned!==store(t?.store)) reasons.push('store_mismatch');
  if(!['walmart','walmart canada','walmart.ca'].includes(title(b?.seller?.name))) reasons.push('seller_unconfirmed');
  if(b?.currency!=='CAD') reasons.push('currency_unconfirmed');
  if(b?.availability?.in_stock!==true) reasons.push('availability_unconfirmed');
  const price=b?.price;
  if(typeof price!=='number'||!Number.isFinite(price)||price<=0||price>1000000||Math.abs(price*100-Math.round(price*100))>1e-6) reasons.push('price_invalid');
  if(typeof fetchedAt!=='string'||!Number.isFinite(Date.parse(fetchedAt))) reasons.push('timestamp_invalid');
  if(reasons.length) return {reasons,proof:null};
  // This evidence is only passed to the restricted publication RPC. It does not confer rights;
  // the RPC requires separate verified internal-use and display-rights records before storing it.
  return {reasons:[],proof:{task_id:t.taskId,attempt:t.attempt,provider:'bluecart_walmart_ca',item_id:t.itemId,gtin:t.gtin,variant_key:t.variantKey,seller:'merchant',zone_key:t.zoneKey,channel:'online',currency:'CAD',usage_rights:'internal_use_and_mutualization',kind:'advertised',available:true,unit_price:price,fetched_at:fetchedAt}};
}
export async function runBlueCartCollection({enabled=false,apiKey,worker,gate,transport,now=()=>new Date()}) {
  if(!enabled||typeof apiKey!=='string'||!apiKey.trim()||typeof worker!=='string'||!worker.trim()||!gate||typeof transport!=='function') return {status:'disabled'};
  const started=now().toISOString();
  let remaining;
  try {
    const r=await transport('https://api.bluecartapi.com/account?api_key='+encodeURIComponent(apiKey),{signal:AbortSignal.timeout(8000),redirect:'error'});
    if(!r.ok) return {status:'balance_unavailable'};
    const data=await r.json(); remaining=data?.account_info?.credits_remaining;
  } catch { return {status:'balance_unavailable'}; }
  if(!Number.isSafeInteger(remaining)||remaining<1) return {status:'balance_unavailable'};
  let t;
  try { t=await gate.prepare({worker,started,remaining}); } catch {return {status:'prepare_uncertain'};}
  if(t?.status!=='dispatched') return {status: typeof t?.status==='string'?t.status:'prepare_refused'};
  if(!isCollectionBinding(t)||t.worker!==worker) return {status:'binding_uncertain'};
  let body;
  try {
    const params=new URLSearchParams({api_key:apiKey,walmart_domain:'walmart.ca',type:'product',item_id:t.itemId,store_id:store(t.store)});
    const r=await transport('https://api.bluecartapi.com/request?'+params,{signal:AbortSignal.timeout(25000),redirect:'error'});
    if(!r.ok) throw Error('provider_http');
    body=await r.json();
  } catch {
    try {await gate.settle({taskId:t.taskId,worker,attempt:t.attempt,credits:null,known:false});}catch{}
    return {status:'billing_uncertain'};
  }
  const credits=body?.request_info?.credits_used_this_request;
  const known=Number.isSafeInteger(credits)&&credits>=0&&credits<=2147483647;
  let settled=false;
  try {settled=(await gate.settle({taskId:t.taskId,worker,attempt:t.attempt,credits:known?credits:null,known}))===true;}catch{}
  if(!known||!settled) return {status:'billing_uncertain'};
  if(credits>1) return {status:'quota_overrun',credits};
  const q=qualifyCollection(t,body,now().toISOString());
  if(!q.proof) return {status:'price_rejected',credits,reasons:q.reasons};
  try {
    const result=await gate.publish({taskId:t.taskId,attempt:t.attempt,contextId:t.contextId,proof:q.proof});
    return {status:typeof result?.status==='string'?result.status:'publication_refused',credits};
  } catch {return {status:'publication_uncertain',credits};}
}

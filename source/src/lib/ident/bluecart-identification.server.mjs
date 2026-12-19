import { explicitRequestCredits } from "./x1-economic.mjs";
// Candidate server-only. No production wiring or grants. Never import from browser.
export function canonicalGtin(value) {
  if (typeof value !== 'string' || /^0+$/.test(value) || !/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(value)) return null;
  const digits = [...value].map(Number); const check = digits.pop();
  return (10-digits.reverse().reduce((s,d,i)=>s+d*(i%2===0?3:1),0)%10)%10===check ? value.padStart(14,'0') : null;
}
const idOk = x => typeof x==='string' && /^\d{1,30}$/.test(x);
// Only normalize identifiers returned by the provider. Keep DB/request IDs strict.
const providerItemId = value => {
  const id = typeof value === 'number'
    ? (Number.isSafeInteger(value) && value > 0 ? String(value) : null)
    : typeof value === 'string' ? value.trim() : null;
  return idOk(id) && !/^0+$/.test(id) ? id : null;
};
const text = x => typeof x==='string' && x.trim() ? x.trim() : null;
// gate is a trusted internal DB bridge, not an HTTP request body. reserve must atomically
// bind operation, exact query/item, account quota, rate, rights, ticket and owner.
// An outstanding reservation is never retried. A crash leaves it reserved for reconciliation.
export async function identifyBlueCart({grantId, userId, expectedGtin, operation, itemId, storeId, searchTerm, apiKey, enabled=false, gate, transport}) {
  const gtin = canonicalGtin(expectedGtin);
  if (!enabled || !apiKey || !gtin || !['search','detail'].includes(operation) || (operation==='detail' && (!idOk(itemId)||!idOk(storeId)))) return {status:'blocked'};
  // Extension : terme de recherche par nom (facultatif) ; sans lui, la recherche se fait par code-barres. Seule la fiche confirme.
  const term = searchTerm===undefined ? expectedGtin : text(searchTerm);
  if (operation==='search' && (!term || term.length>120)) return {status:'blocked'};
  if (!gate || typeof gate.reserve!=='function' || typeof gate.settle!=='function' || typeof transport!=='function') return {status:'blocked'};
  const binding={grantId,userId,gtin,operation,itemId:operation==='detail'?itemId:null,storeId:operation==='detail'?storeId:null};
  const reservation=await gate.reserve(binding);
  if (!reservation || typeof reservation.id!=='string') return {status:'blocked'};
  const params=new URLSearchParams({api_key:apiKey,walmart_domain:'walmart.ca',type:operation==='search'?'search':'product'});
  if(operation==='search') params.set('search_term',term); else {params.set('item_id',itemId);params.set('store_id',storeId);}
  let body;
  try {
    const response=await transport('https://api.bluecartapi.com/request?'+params,{signal:AbortSignal.timeout(25000),redirect:'manual'});
    if(!response.ok) throw Error('http');
    body=await response.json();
  } catch {await gate.settle({id:reservation.id,uncertain:true});return {status:'uncertain'};}
  const credits=explicitRequestCredits(body?.request_info);
  if (credits===null) {await gate.settle({id:reservation.id,uncertain:true});return {status:'uncertain'};}
  // Settlement derives CAD from the immutable database tariff; no client-supplied monetary amount.
  const settled=await gate.settle({id:reservation.id,credits,uncertain:false});
  if(settled!==true || !Number.isSafeInteger(reservation.maxCredits) || credits>reservation.maxCredits) return {status:'blocked_after_billing'};
  // Refus conservés comme preuve : motifs détaillés et identifiants renvoyés, jamais de prix, d'adresse d'appel ni de clé.
  const cut=x=>{const t=typeof x==='number'?String(x):text(x);return t?t.replace(/api_key=[^&\s]+/gi,'api_key=…').slice(0,300):null;};
  if(body?.request_info?.success!==true) return {status:'provider_failure',rejection:{reasons:['provider_failure'],message:cut(body?.request_info?.message)}};
  if(body?.request_parameters?.walmart_domain!=='walmart.ca') return {status:'wrong_market',rejection:{reasons:['wrong_market'],market:cut(body?.request_parameters?.walmart_domain)}};
  if(operation==='search') {
    const hasArray=Array.isArray(body.search_results);
    const rows=hasArray?body.search_results:[];
    const inspected=rows.slice(0,40);
    let invalidItemIds=0, acceptedNumericItemIds=0;
    const candidates=inspected.flatMap(r=>{
      const p=r?.product??r;
      const id=providerItemId(p?.item_id);
      if(!id){invalidItemIds++;return [];}
      if(typeof p.item_id==='number')acceptedNumericItemIds++;
      return [{itemId:id,title:text(p.title),exactGtin:canonicalGtin(p.upc)===gtin}];
    });
    // Aggregate diagnostics only: no raw response, credentials, prices or URLs.
    const searchDiagnostics={rawCount:hasArray?rows.length:null,inspectedCount:inspected.length,
      acceptedCount:candidates.length,invalidItemIds,acceptedNumericItemIds,
      truncatedCount:rows.length-inspected.length};
    if(!hasArray || (inspected.length>0 && candidates.length===0))
      return {status:'provider_failure',rejection:{reasons:[!hasArray?'search_results_missing_or_invalid':'all_item_ids_invalid']},searchDiagnostics,shape:{
        keys:Object.keys(body).filter(k=>['request_info','request_parameters','request_metadata','search_results','category_info','pagination','location_info','search_information','product','results','error'].includes(k)),
        resultsType:!Object.hasOwn(body,'search_results')?'absent':body.search_results===null?'null':hasArray?'array':typeof body.search_results
      }};
    return {status:'candidates',candidates,searchDiagnostics}; // Never confirms a product from a search hit.
  }
  const p=body.product;
  const returnedStore=text(body.location_info?.store_id)??text(body.location_info?.store?.id);
  if(!p || providerItemId(p.item_id)!==itemId || canonicalGtin(p.upc)!==gtin || !text(p.title)) {
    const reasons=[];
    if(!p) reasons.push('no_product'); else {
      if(providerItemId(p.item_id)!==itemId) reasons.push('item_mismatch');
      const upc=cut(p.upc);
      if(!upc) reasons.push('barcode_missing'); else if(canonicalGtin(upc)===null) reasons.push('barcode_invalid'); else if(canonicalGtin(upc)!==gtin) reasons.push('barcode_mismatch');
      if(!text(p.title)) reasons.push('title_missing');
    }
    if(!reasons.length) reasons.push('unconfirmed');
    const link=cut(p?.link);
    const barcodes=[...new Set([p?.upc,p?.ean,p?.gtin,p?.gtin14].map(cut).filter(x=>x&&/^\d{6,14}$/.test(x)))];
    return {status:'unconfirmed',rejection:{reasons,expectedGtin:gtin,returned:{itemId:cut(p?.item_id),productId:cut(p?.product_id),title:cut(p?.title),brand:cut(p?.brand),barcodes,link:link&&/^https:\/\/www\.walmart\.ca\//.test(link)?link:null,store:cut(returnedStore)}}};
  }
  const norm=x=>idOk(x)?x.replace(/^0+(?=\d)/,''):null;
  return {status:'identity_candidate',identity:{gtin,itemId,title:text(p.title),brand:text(p.brand)},storeMatches:norm(returnedStore)!==null&&norm(returnedStore)===norm(storeId),pricePublishable:false};
}

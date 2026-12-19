import { readFileSync } from 'node:fs';
import { planReceipt } from '../../src/lib/ident/local-plan.ts';
export const lines=[
 ['MUG SET','627735799280',797],['SAC PAQ8','840213744820',898],['40CT TISSUE','840213745290',498],
 ['GNOCPSMZOV','058441900810',528],['ESSUICITR GV','681131528660',497],['GNOCPSMZOV','058441900810',528],
 ['GNOCPSMZOV','058441900810',528],['YFM SL MARB','627735263390',448],['IOGO NANO','629025350450',367],
 ['CARS-COLOUR','194735354700',997],['CARS-RAOUL','887961722040',797],['CARS-AST','194735342930',797],
 ['CARS-FLMOR','194735342760',797],['CARS-JD-MCP','887961725790',797],['SAC A PROV.','067914544890',297]
].map(([label,code,cents],i)=>({id:String(i+1),label,code,cents,qty:1}));
export const market={merchant:'Walmart',domain:'walmart.ca',store:'03007',currency:'CAD',country:'CA',seller:'Walmart',channel:'in_store'};
const d=JSON.parse(readFileSync(new URL('./historical-record.json',import.meta.url)));
const p=d.product;
const fact={merchant:market.merchant,domain:p.request_parameters.walmart_domain,country:'CA',gtin:p.product.upc,
 itemId:p.item_id_requested,recordItemId:p.product.item_id,source:'archived_diagnostic',proofId:'offline-only',
 variant:p.product.title.match(/\d+x\d+ml/i)?.[0]??'',verifiedAt:Date.parse(d.at),identityUse:true,revoked:false};
export const sample={lines,market,facts:[fact],quotes:[],now:Date.parse(d.at),identityTTL:36*3600000,
 priceTTL:86400000,routes:[],budgetCents:0,uncertain:false,cycle:'historical-replay',attempted:[]};
export function replay(){
 const subtotal=lines.reduce((s,r)=>s+r.cents,0);
 return {mode:'offline_historical_evidence_only',subtotal,total:subtotal+359+715,
  requestedInArchive:p.store_id_requested,returnedInArchive:p.location_info.store_id,receiptStore:market.store,
  ...planReceipt(sample)};
}
if(import.meta.main)console.log(JSON.stringify(replay(),null,2));

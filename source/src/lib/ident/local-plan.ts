// For trusted server-side facts only. This dry-run planner cannot make a request or publish a price.
import { matchesZone, sameCode, sameStore, storeKey, targets, validBarcode } from "./decision-core.ts";
import type { Line } from "./decision-core.ts";
import { priceContextKey } from "../product-identity.ts";
type Market={merchant:string,domain:string,country:string,currency:string,seller:string,store:string,channel:string};
type Fact={merchant:string,domain:string,country:string,gtin:string,itemId:string,recordItemId:string,
  source:string,proofId:string,variant:string,verifiedAt:number,identityUse:boolean,revoked:boolean};
type Quote=Market & {source:string,gtin:string,itemId:string,variant:string,observedAt:number,
  cents:number,inStock:boolean,priceUse:boolean,proofId:string,revoked:boolean};
type Route={provider:string,domain:string,channel:string,approved:boolean,healthy:boolean,storeVerified:boolean,
  costCents:number,credits:number};
type PlanInput={market:Market,lines:Line[],facts:Fact[],quotes:Quote[],now:number,identityTTL:number,priceTTL:number,
  routes:Route[],budgetCents:number,uncertain:boolean,cycle:string,attempted:string[]};
const amount=(v:number)=>Number.isSafeInteger(v)&&v>=0;
const fresh=(now:number,t:number,ttl:number)=>amount(now)&&amount(t)&&amount(ttl)&&ttl>0&&t<=now&&now-t<ttl;
const present=(s:string)=>typeof s==="string"&&s.trim().length>0&&!s.includes("|");
export function planReceipt(x:PlanInput){
  const m=x.market;
  const store=storeKey(m.store);
  if(!store||![m.merchant,m.country,m.currency,m.domain,m.seller,m.channel,x.cycle].every(present)
     ||!amount(x.budgetCents)) throw Error("invalid_context");
  const proposals=new Map<string,{provider:string,key:string,context:string,itemId:string,costCents:number}>();
  const attempted=new Set(x.attempted);
  const routes=x.routes.filter(r=>r.domain===m.domain&&r.channel===m.channel&&r.approved===true&&r.healthy===true
    &&r.storeVerified===true&&present(r.provider)&&amount(r.costCents)&&amount(r.credits))
    .map(r=>({...r})).sort((a,b)=>a.costCents-b.costCents || a.provider.localeCompare(b.provider));
  if(new Set(routes.map(r=>r.provider)).size!==routes.length)throw Error("duplicate_route");
  function byCode<T extends {gtin:string}>(records:T[]){
    const index=new Map<string,T[]>();
    for(const record of records){
      if(!validBarcode(record.gtin))continue;
      const key=record.gtin.padStart(14,"0");
      const bucket=index.get(key)??[];
      bucket.push(record);
      index.set(key,bucket);
    }
    return index;
  }
  const factIndex=byCode(x.facts),quoteIndex=byCode(x.quotes);
  let left=x.budgetCents;
  const groups=targets(x.lines).map(t=>{
    const row={ids:t.lines.map(l=>l.id),label:t.lines[0]!.label,qty:t.lines.reduce((s,l)=>s+l.qty,0),
      identity:false,localEvidence:false,active:false};
    if(!t.codes.length)return {...row,status:t.kind};
    const matches=t.codes.flatMap(c=>factIndex.get(c.padStart(14,"0"))??[]).filter(f=>f.merchant===m.merchant&&f.country===m.country&&f.domain===m.domain
      &&f.identityUse===true&&f.revoked===false&&fresh(x.now,f.verifiedAt,x.identityTTL)&&present(f.proofId)
      &&present(f.source)&&present(f.itemId)&&f.itemId===f.recordItemId&&t.codes.some(c=>sameCode(c,f.gtin)));
    if(!matches.length)return {...row,status:"identity_needed"};
    const keys=new Set(matches.map(f=>JSON.stringify([f.gtin.padStart(14,"0"),f.itemId,f.variant])));
    if(keys.size!==1)return {...row,status:"ambiguous_identity"};
    const f=matches[0]!;
    row.identity=true;
    if(!present(f.variant))return {...row,status:"variant_needed"};
    const ctx=priceContextKey({merchantId:m.merchant,productId:f.gtin.padStart(14,"0"),country:m.country,currency:m.currency,
      seller:m.seller,zoneKey:"store:"+store,channel:m.channel,variantKey:f.variant});
    const eligible=(quoteIndex.get(f.gtin.padStart(14,"0"))??[]).filter(q=>q.merchant===m.merchant&&q.domain===m.domain&&q.country===m.country&&q.currency===m.currency
      &&q.seller===m.seller&&sameStore(q.store,store)&&matchesZone(ctx.zoneKey,q.store)&&q.channel===m.channel
      &&q.itemId===f.itemId&&q.variant===f.variant&&sameCode(f.gtin,q.gtin)&&present(q.source)&&present(q.proofId)
      &&q.priceUse===true&&q.revoked===false&&fresh(x.now,q.observedAt,x.priceTTL)).sort((a,b)=>b.observedAt-a.observedAt);
    const q=eligible[0];
    if(q && eligible.some(p=>p.observedAt===q.observedAt&&(p.cents!==q.cents||p.inStock!==q.inStock)))
      return {...row,status:"conflicting_quotes"};
    if(q && q.inStock===true && amount(q.cents) && q.cents>0)
      return {...row,localEvidence:true,status:"review_by_verifier",proofId:q.proofId};
    if(x.uncertain!==false)return {...row,status:"billing_hold"};
    const context=JSON.stringify([x.cycle,m.domain,ctx.key,f.itemId]);
    if(proposals.has(context))return {...row,status:"shared_proposal",context};
    for(const r of routes){
      const key=JSON.stringify([context,r.provider]);
      if(attempted.has(key)||!r.credits||r.costCents>left)continue;
      left-=r.costCents;r.credits--;
      proposals.set(context,{provider:r.provider,key,context,itemId:f.itemId,costCents:r.costCents});
      return {...row,status:"proposed_only",context};
    }
    return {...row,status:routes.length?"quota_or_attempt_limit":"local_source_needed"};
  });
  return {lineCount:x.lines.length,distinct:groups.length,identified:groups.filter(g=>g.identity).length,
    localEvidence:groups.filter(g=>g.localEvidence).length,groups,proposals:[...proposals.values()],
    proposedCents:x.budgetCents-left,dispatchAllowed:false,activeWatchesCreated:0};
}

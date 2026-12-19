import test from 'node:test';
import assert from 'node:assert/strict';
import { nextIdentStep,autoOutcome,searchTerms,candidateRejections } from '../../src/lib/ident/ident-pilot.ts';
import { chooseHypothesis,targets,nextTerm,matchesZone } from '../../src/lib/ident/decision-core.ts';
import { planReceipt } from '../../src/lib/ident/local-plan.ts';
import { runBoundIdentification } from '../../src/lib/ident/bridge.server.mjs';
import { sameUpc,offerLocation } from '../../src/lib/search-provider.ts';
import { lines,sample,replay,market } from './replay.mjs';
const fact=sample.facts[0],main={...sample,lines:[lines[8]]};
const quote={...market,store:'3007',priceUse:true,revoked:false,source:'fixture',proofId:'synthetic',
  gtin:fact.gtin,itemId:fact.itemId,variant:fact.variant,cents:349,observedAt:sample.now,inStock:true};
const route={domain:market.domain,channel:market.channel,provider:'simulator',approved:true,healthy:true,storeVerified:true,costCents:0,credits:1};
const attempt={state:'settled',id:'first',operation:'search',credits:1,result:{status:'provider_failure',rejection:{reasons:['search_results_missing_or_invalid']}}};
const step=(a)=>nextIdentStep({attempts:[a]});
test('ticket transcribed and diagnostic replayed, no fabricated prices',()=>{
 const r=replay();assert.deepEqual([r.lineCount,r.distinct,r.subtotal,r.total,r.identified,r.localEvidence,r.activeWatchesCreated],[15,13,9571,10645,1,0,0]);
 assert.equal(r.groups.find(g=>g.identity).label,'IOGO NANO');assert.equal(r.groups.find(g=>g.ids.length===3).qty,3);
 assert.equal(planReceipt({...sample,facts:[]}).identified,0);
});
test('unknown and weighted items remain distinct',()=>assert.deepEqual(targets(['200000000000','xxx','xxx'].map((code,i)=>({...lines[i],code}))).map(x=>x.codes),[[],[],[]]));
test('duplicate id refused',()=>assert.throws(()=>targets([lines[0],lines[0]])));
test('strict identifier comparison',()=>{
 assert.ok(sameUpc(fact.gtin,'0'+fact.gtin));for(const v of ['629025350450','abc'+fact.gtin,'000000000000',null,''])assert.equal(sameUpc(v,v),false);
});
test('store number belongs only to its original zone',()=>{
 assert.ok(matchesZone('store:03007','3007'));for(const v of ['1061','30-07',null,'0',''])assert.equal(offerLocation('3007',v).location_verified,false);
});
test('alternative hypothesis and conflict',()=>{
 const codes=targets([lines[10]])[0].codes;
 assert.equal(codes.length,2);assert.equal(chooseHypothesis(codes,new Set(),new Set([codes[1]])),codes[1]);
 assert.equal(chooseHypothesis(codes,new Set(codes),new Set()),null);
});
test('name is only a hint and normalized repeats are skipped',()=>{
 const terms=searchTerms([{name:'Disney/Pixar Cars Raoul Caroule',brand:'Disney Pixar Cars'}]);
 assert.ok(terms[0].includes('Raoul'));assert.notEqual(nextTerm(terms,['  '+terms[0].toUpperCase()]),terms[0]);
 assert.equal(step({ ...attempt,result:{status:'candidates',candidates:[{itemId:'5',exactGtin:false,title:terms[0]}]}}).operation,'exhaust');
});
test('only the settled initial structure error unlocks a name search',()=>{
 assert.equal(step(attempt).operation,'exhaust');assert.deepEqual(step({...attempt,state:'exhausted'}),{operation:'search',named:true});
 for(const state of ['uncertain','reserved'])assert.equal(step({...attempt,state}).operation,null);
 for(const result of [null,{...attempt.result,term:'tried'}, {status:'wrong_market'}, {status:'provider_failure'}, {status:'candidates',candidates:[{}]}])
   assert.equal(autoOutcome({status:'stopped',reason:step({...attempt,result}).reason}),'halt');
});
test('a failed detail and an unpersisted identity cannot be retried or reported as finished',()=>{
 assert.equal(autoOutcome({status:'catalog_pending'}),'halt');
 assert.equal(autoOutcome({status:'stopped',reason:step({...attempt,operation:'detail'}).reason}),'halt');
});
test('simulated end to end identification with missing array, name and exact product',async()=>{
 const log=[],attempts=[],terms=searchTerms([{name:'Example Strawberry 6x93ml',brand:'Example'}]);
 const refs=[{name:terms[0],brand:'Example'}];let sent=0;
 const rpc=async(n,p)=>{
  if(n==='ds_ident_reserve_bound')return [{id:String(log.length),max_credits:1}];
  if(n==='ds_ident_settle_quota')return p.p_credits===1&&!p.p_uncertain;
  if(n==='ds_ident_save_result'){log.push(p.p_result);return true}
  throw Error(n);
 };
 const transport=async(url)=>{
  const u=new URL(url);assert.ok(!u.searchParams.has('gtin'));sent++;
  const body={request_info:{success:true,credits_used_this_request:1},request_parameters:{walmart_domain:'walmart.ca'}};
  if(sent===1){assert.equal(u.searchParams.get('search_term'),fact.gtin);body.privateField='redact'}
  if(sent===2){assert.equal(u.searchParams.get('search_term'),terms[0]);body.search_results=[{item_id:555,title:terms[0]}]}
  if(sent===3){assert.equal(u.searchParams.get('item_id'),'555');body.product={item_id:555,title:terms[0],upc:fact.gtin};body.location_info={store_id:'1061'}}
  return {ok:true,json:async()=>body};
 };
 for(let i=0;i<4;i++){
  const action=nextIdentStep({attempts},{gate:c=>candidateRejections(refs,c.title)});
  if(action.operation==='exhaust'){attempts.find(a=>a.id===action.attemptId).state='exhausted';continue}
  const binding={userId:'u',grantId:'g',expectedGtin:fact.gtin,storeId:'3007',operation:action.operation,itemId:action.itemId,searchTerm:action.named?terms[0]:undefined};
  const result=await runBoundIdentification({rpc,transport,enabled:true,apiKey:'fictional',binding});
  attempts.push({id:String(i),state:'settled',operation:action.operation,result});
 }
 assert.equal(sent,3);assert.equal(log[0].shape.resultsType,'absent');assert.ok(!JSON.stringify(log).includes('privateField'));
 assert.equal(log[2].status,'identity_candidate');assert.equal(log[2].storeMatches,false);assert.equal(log[2].pricePublishable,false);
});
test('positive local evidence remains under review',()=>{
 const r=planReceipt({...main,quotes:[quote]});assert.equal(r.localEvidence,1);assert.equal(r.dispatchAllowed,false);assert.equal(r.activeWatchesCreated,0);
});
for(const [k,v] of Object.entries({store:'1061',gtin:'629025350450',domain:'walmart.com',country:'US',seller:'other',currency:'USD',channel:'online',priceUse:false,revoked:true,variant:'other',inStock:false,cents:0,itemId:'9',proofId:''}))
 test('refuses incompatible price / '+k,()=>assert.equal(planReceipt({...main,quotes:[{...quote,[k]:v}]}).localEvidence,0));
test('future, expired and conflicting quotes fail closed',()=>{
 for(const observedAt of [sample.now+1,sample.now-sample.priceTTL])assert.equal(planReceipt({...main,quotes:[{...quote,observedAt}]}).localEvidence,0);
 assert.equal(planReceipt({...main,quotes:[quote,{...quote,cents:420}]}).localEvidence,0);
});
test('ambiguity and revocation stop the price path',()=>{
 for(const facts of [[fact,{...fact,variant:'other'}],[{...fact,revoked:true}],[{...fact,recordItemId:'1'}],[{...fact,identityUse:false}],[{...fact,verifiedAt:0}]])
 assert.equal(planReceipt({...main,facts,quotes:[quote]}).identified,0);
});
test('remaining budget, authorization, uncertainty and provider capability',()=>{
 for(const r of [{credits:0},{approved:false},{costCents:1},{storeVerified:false},{healthy:false}])
   assert.equal(planReceipt({...main,routes:[{...route,...r}]}).proposals.length,0);
 assert.equal(planReceipt({...main,routes:[route],uncertain:true}).proposals.length,0);
});
test('another approved provider can take over without repeating the first one',()=>{
 const first=planReceipt({...main,routes:[route]});assert.equal(first.proposals.length,1);
 const next=planReceipt({...main,routes:[route,{...route,provider:'other'}],attempted:[first.proposals[0].key]});
 assert.equal(next.proposals[0].provider,'other');
});
test('synthetic all lines, separate evidence, budget and review',()=>{
 const facts=targets(lines).map((g,i)=>({...fact,gtin:g.codes[0],itemId:String(i+1),recordItemId:String(i+1),variant:'test-'+i}));
 const quotes=facts.map(f=>({...quote,gtin:f.gtin,itemId:f.itemId,variant:f.variant,proofId:'Q'+f.itemId}));
 const r=planReceipt({...sample,facts,quotes});assert.equal(r.identified,13);assert.equal(r.localEvidence,13);assert.equal(r.activeWatchesCreated,0);
 const limited=planReceipt({...sample,facts,routes:[{...route,credits:12,costCents:2}],budgetCents:7});
 assert.equal(limited.proposals.length,3);assert.equal(limited.proposedCents,6);
});
test('rejected detail cannot be proposed again after restart',()=>{
 const attempts=[{...attempt,result:{status:'candidates',candidates:[{itemId:'8',exactGtin:true}]}},
  {...attempt,operation:'detail',state:'exhausted',result:{status:'unconfirmed',rejection:{returned:{itemId:'8'}}}}];
 assert.equal(nextIdentStep({attempts}).operation,'exhaust');
});
test('a new cycle permits a new price proposal, the same cycle cannot repeat',()=>{
 const p={...main,routes:[route]},first=planReceipt(p).proposals[0];
 assert.equal(planReceipt({...p,attempted:[first.key]}).proposals.length,0);
 assert.equal(planReceipt({...p,attempted:[first.key],cycle:'tomorrow'}).proposals.length,1);
});
test('line amounts are never used as current price evidence',()=>{
 const r=planReceipt({...main,lines:[{...lines[8],cents:9999}],quotes:[]});
 assert.equal(r.localEvidence,0);assert.equal(r.activeWatchesCreated,0);
});

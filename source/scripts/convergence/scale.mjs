import {planReceipt} from '../../src/lib/ident/local-plan.ts';
import {gtinCheckDigit} from '../../src/lib/product-identity.ts';
import {sample} from './replay.mjs';
import assert from 'node:assert/strict';
const n=10000;
const lines=[],facts=[],quotes=[];
for(let i=0;i<n;i++){
  const body=String(81000000000+i),gtin=body+gtinCheckDigit(body),itemId=String(i+1);
  lines.push({id:itemId,code:body+'0',label:'synthetic '+i,cents:190,qty:1});
  facts.push({...sample.facts[0],itemId,recordItemId:itemId,gtin,proofId:'F'+i,variant:'1unit',source:'sim'});
  quotes.push({...sample.market,itemId,gtin,observedAt:sample.now,priceUse:true,revoked:false,cents:180,inStock:true,
      source:'sim',variant:'1unit',proofId:'Q'+i});
}
let started=performance.now();
const result=planReceipt({...sample,lines,facts,quotes});
const ms=Math.round(performance.now()-started);
assert.equal(result.localEvidence,n);assert.equal(result.identified,n);
assert.equal(result.proposals.length,0);assert.equal(result.activeWatchesCreated,0);
const repeated=lines.map(l=>({...lines[0],id:l.id}));
const pooled=planReceipt({...sample,lines:repeated,facts,quotes:[],routes:[{provider:'sim',domain:sample.market.domain,
  channel:sample.market.channel,approved:true,healthy:true,storeVerified:true,costCents:0,credits:10000}]});
assert.equal(pooled.proposals.length,1);assert.equal(pooled.groups[0].qty,n);
console.log(JSON.stringify({mode:'in_memory_synthetic',node:process.version,lines:n,distinct:result.distinct,
  simulatedQuotesForReview:result.localEvidence,ms,identicalLines:n,proposalsForIdenticalLines:pooled.proposals.length,
  externalCalls:0,realWatches:0},null,2));

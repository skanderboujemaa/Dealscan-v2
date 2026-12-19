import test from 'node:test';
import assert from 'node:assert/strict';
import {explicitRequestCredits} from './x1-economic.mjs';
import {identifyBlueCart} from './bluecart-identification.server.mjs';
for (const v of [undefined,null,-1,0.5,'1',NaN,Infinity,2147483648]) test('invalid billing '+String(v),()=>assert.equal(explicitRequestCredits({credits_used_this_request:v}),null));
for (const v of [0,1,2,2147483647]) test('exact billing '+v,()=>assert.equal(explicitRequestCredits({credits_used_this_request:v}),v));
test('aggregate account response never establishes a request cost',()=>assert.equal(explicitRequestCredits({credits_used:100,credits_remaining:50,success:true}),null));
test('missing cost preserves reservation; no second call and no proof',async()=>{
 const calls=[]; const r=await identifyBlueCart({grantId:'g',userId:'u',expectedGtin:'036000566178',operation:'search',apiKey:'fixture',enabled:true,
 gate:{reserve:async()=>({id:'a',maxCredits:1}),settle:async x=>{calls.push(x);return true;}},transport:async()=>{calls.push('transport');return {ok:true,json:async()=>({request_info:{success:true,credits_used:100},search_results:[]})};}});
 assert.equal(r.status,'uncertain');assert.deepEqual(calls,['transport',{id:'a',uncertain:true}]);
});

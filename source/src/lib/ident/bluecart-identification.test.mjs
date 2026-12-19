import test from 'node:test';import assert from 'node:assert/strict';import {canonicalGtin,identifyBlueCart} from './bluecart-identification.server.mjs';
const response={request_info:{success:true,credits_used_this_request:1},request_parameters:{walmart_domain:'walmart.ca'},product:{item_id:'123',upc:'036000566178',title:'Fixture'},location_info:{store_id:'1061'}};
function setup(body=response, overrides={}) {let calls=0, settlements=[];const args={grantId:'g',userId:'u',expectedGtin:'036000566178',operation:'detail',itemId:'123',storeId:'01203',apiKey:'fake',enabled:true,gate:{reserve:async()=>({id:'a',maxCredits:1}),settle:async x=>(settlements.push(x),true)},transport:async (url,opts)=>{calls++;assert.equal(new URL(url).searchParams.get('walmart_domain'),'walmart.ca');assert.equal(opts.redirect,'manual');return {ok:true,json:async()=>body}},...overrides};return {run:()=>identifyBlueCart(args),calls:()=>calls,settlements};}
test('GTIN check digit',()=>{assert.equal(canonicalGtin('036000566178'),'00036000566178');assert.equal(canonicalGtin('036000566170'),null)});
test('GTIN equivalence',()=>assert.equal(canonicalGtin('0036000566178'),canonicalGtin('036000566178')));
test('disabled no transport',async()=>{const s=setup(response,{enabled:false});assert.equal((await s.run()).status,'blocked');assert.equal(s.calls(),0)});
test('no reservation no call',async()=>{const s=setup(response,{gate:{reserve:async()=>null,settle:async()=>true}});assert.equal((await s.run()).status,'blocked');assert.equal(s.calls(),0)});
test('invalid detail identifier',async()=>{const s=setup(response,{itemId:'https://example.com'});assert.equal((await s.run()).status,'blocked');assert.equal(s.calls(),0)});
test('wrong store identity candidate only',async()=>{const r=await setup().run();assert.equal(r.status,'identity_candidate');assert.equal(r.storeMatches,false);assert.equal(r.pricePublishable,false)});
test('correct store never publishes price',async()=>{const r=await setup({...response,location_info:{store_id:'1203'}}).run();assert.equal(r.storeMatches,true);assert.equal(r.pricePublishable,false)});
test('wrong UPC rejected',async()=>assert.equal((await setup({...response,product:{...response.product,upc:'036000566170'}}).run()).status,'unconfirmed'));
test('wrong item rejected',async()=>assert.equal((await setup({...response,product:{...response.product,item_id:'124'}}).run()).status,'unconfirmed'));
test('missing billing uncertain',async()=>{const s=setup({...response,request_info:{success:true}});assert.equal((await s.run()).status,'uncertain');assert.deepEqual(s.settlements,[{id:'a',uncertain:true}])});
test('network error uncertain',async()=>{const s=setup(response,{transport:async()=>{throw Error('timeout')}});assert.equal((await s.run()).status,'uncertain');assert.equal(s.settlements[0].uncertain,true)});
test('overrun blocks result',async()=>assert.equal((await setup({...response,request_info:{success:true,credits_used_this_request:2}}).run()).status,'blocked_after_billing'));
test('wrong country rejected',async()=>assert.equal((await setup({...response,request_parameters:{walmart_domain:'walmart.com'}}).run()).status,'wrong_market'));
test('search results never confirm',async()=>{const r=await setup({...response,search_results:[{product:response.product}]},{operation:'search'}).run();assert.equal(r.status,'candidates');assert.equal(r.candidates[0].exactGtin,true)});
test('provider failure not identity',async()=>assert.equal((await setup({...response,request_info:{success:false,credits_used_this_request:1}}).run()).status,'provider_failure'));

test('named search sends the name, never confirms',async()=>{let sent=null;const s=setup({...response,search_results:[{product:{item_id:'55',title:'Named'}}]},{operation:'search',searchTerm:'brand name 56',transport:async url=>{sent=new URL(url).searchParams.get('search_term');return {ok:true,json:async()=>({...response,search_results:[{product:{item_id:'55',title:'Named'}}]})}}});const r=await s.run();assert.equal(sent,'brand name 56');assert.equal(r.status,'candidates');assert.equal(r.candidates[0].exactGtin,false)});
test('empty search term blocked',async()=>{const s=setup(response,{operation:'search',searchTerm:'  '});assert.equal((await s.run()).status,'blocked');assert.equal(s.calls(),0)});

test('refusal keeps detailed reasons and returned identifiers, never a price',async()=>{const r=await setup({...response,product:{...response.product,upc:'036000566170',price:9.99}}).run();assert.deepEqual(r.rejection.reasons,['barcode_invalid']);assert.equal(r.rejection.returned.itemId,response.product.item_id);assert.ok(!JSON.stringify(r).includes('9.99'));});

test('numeric provider item ID survives search and preserves strict GTIN', async()=>{
  const r=await setup({...response,search_results:[{product:{...response.product,item_id:123}}]},{operation:'search'}).run();
  assert.equal(r.status,'candidates');
  assert.deepEqual(r.candidates,[{itemId:'123',title:'Fixture',exactGtin:true}]);
  assert.deepEqual(r.searchDiagnostics,{rawCount:1,inspectedCount:1,acceptedCount:1,invalidItemIds:0,acceptedNumericItemIds:1,truncatedCount:0});
});

test('numeric provider detail ID may match exact string request, never publish price', async()=>{
  const r=await setup({...response,product:{...response.product,item_id:123}}).run();
  assert.equal(r.status,'identity_candidate');assert.equal(r.identity.itemId,'123');assert.equal(r.pricePublishable,false);
});

test('numeric request IDs remain blocked before transport', async()=>{
  const s=setup(response,{itemId:123});assert.equal((await s.run()).status,'blocked');assert.equal(s.calls(),0);
});

test('wrong numeric detail ID and numeric UPC remain unconfirmed',async()=>{
  assert.equal((await setup({...response,product:{...response.product,item_id:124}}).run()).status,'unconfirmed');
  assert.equal((await setup({...response,product:{...response.product,item_id:123,upc:36000566178}}).run()).status,'unconfirmed');
});

test('search skips unsafe, fractional, negative, zero and non-digit identifiers',async()=>{
  const ids=[Number.MAX_SAFE_INTEGER+1,1.2,-1,0,null,'12e3','https://example.invalid','00123'];
  const r=await setup({...response,search_results:ids.map(item_id=>({product:{item_id,title:'Fixture'}}))},{operation:'search'}).run();
  assert.deepEqual(r.candidates,[{itemId:'00123',title:'Fixture',exactGtin:false}]);
  assert.equal(r.searchDiagnostics.invalidItemIds,7);assert.equal(r.searchDiagnostics.rawCount,8);
});

test('empty, absent, malformed and totally rejected results are distinguishable',async()=>{
  const run=async search_results=>setup({...response,search_results},{operation:'search'}).run();
  const empty=await run([]);assert.equal(empty.status,'candidates');assert.equal(empty.searchDiagnostics.rawCount,0);
  for(const v of [undefined,{},null]){
    const r=await run(v);assert.equal(r.status,'provider_failure');assert.equal(r.searchDiagnostics.rawCount,null);
    assert.deepEqual(r.rejection.reasons,['search_results_missing_or_invalid']);
  }
  const rejected=await run([{product:{item_id:1.5}}]);
  assert.equal(rejected.status,'provider_failure');assert.equal(rejected.searchDiagnostics.rawCount,1);
  assert.deepEqual(rejected.rejection.reasons,['all_item_ids_invalid']);
});

test('first barcode search uses validated expected GTIN, never raw receipt code',async()=>{
  let sent=null;
  const s=setup(response,{expectedGtin:'627735799285',operation:'search',transport:async(url)=>{
    sent=new URL(url).searchParams.get('search_term');
    return {ok:true,json:async()=>({...response,search_results:[]})};
  }});
  assert.equal((await s.run()).status,'candidates');assert.equal(sent,'627735799285');
  const invalid=setup(response,{expectedGtin:'627735799280',operation:'search'});
  assert.equal((await invalid.run()).status,'blocked');assert.equal(invalid.calls(),0);
});

test('diagnostics report truncation and never retain raw payload or price',async()=>{
  const rows=Array.from({length:45},(_,i)=>({product:{item_id:i+1,title:'Fixture',price:9.99,secret:'secret_fixture'}}));
  const r=await setup({...response,search_results:rows},{operation:'search'}).run();
  assert.equal(r.searchDiagnostics.rawCount,45);assert.equal(r.searchDiagnostics.inspectedCount,40);
  assert.equal(r.searchDiagnostics.truncatedCount,5);assert.equal(r.candidates.length,40);
  assert.ok(!JSON.stringify(r).includes('secret_fixture'));assert.ok(!JSON.stringify(r).includes('9.99'));
});

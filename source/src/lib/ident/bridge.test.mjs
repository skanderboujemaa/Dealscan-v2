import test from 'node:test';import assert from 'node:assert/strict';import {runBoundIdentification} from './bridge.server.mjs';
function setup({reserve=true,save=true,enabled=true}={}){let ops=[];const args={enabled,apiKey:'fixture',binding:{grantId:'g',userId:'u',expectedGtin:'036000566178',operation:'search'},rpc:async(n,p)=>{ops.push(n);if(n==='ds_ident_reserve_bound'){assert.equal(p.p_gtin,'00036000566178');return reserve?[{id:'a',max_credits:1}]:[]}if(n==='ds_ident_settle_quota'){assert.equal(p.p_credits,1);return true}return save},transport:async()=>{ops.push('transport');return {ok:true,json:async()=>({request_info:{success:true,credits_used_this_request:1},request_parameters:{walmart_domain:'walmart.ca'},search_results:[]})}}};return {run:()=>runBoundIdentification(args),ops}}
test('reserve and claim before transport, settle then persist',async()=>{const s=setup();assert.equal((await s.run()).status,'candidates');assert.deepEqual(s.ops,['ds_ident_reserve_bound','transport','ds_ident_settle_quota','ds_ident_save_result'])});
test('denied reservation never sends',async()=>{const s=setup({reserve:false});assert.equal((await s.run()).status,'blocked');assert.deepEqual(s.ops,['ds_ident_reserve_bound'])});
test('failure to persist proof blocks result',async()=>{const s=setup({save:false});assert.equal((await s.run()).status,'proof_not_saved')});
test('disabled no database or network',async()=>{const s=setup({enabled:false});assert.equal((await s.run()).status,'blocked');assert.deepEqual(s.ops,[])});

test('bridge persists aggregate search diagnostics only after reservation and settlement',async()=>{
  const ops=[];let persisted;
  const result=await runBoundIdentification({
    enabled:true,apiKey:'fixture',binding:{grantId:'g',userId:'u',expectedGtin:'036000566178',operation:'search'},
    rpc:async(name,args)=>{ops.push(name);if(name==='ds_ident_reserve_bound')return [{id:'a',max_credits:1}];
      if(name==='ds_ident_save_result')persisted=args.p_result;return true;},
    transport:async()=>{ops.push('transport');return {ok:true,json:async()=>({
      request_info:{success:true,credits_used_this_request:1},request_parameters:{walmart_domain:'walmart.ca'},
      search_results:[{product:{item_id:123,title:'Fixture',price:9.99}}]})};}
  });
  assert.equal(result.status,'candidates');assert.equal(persisted.searchDiagnostics.acceptedNumericItemIds,1);
  assert.deepEqual(ops,['ds_ident_reserve_bound','transport','ds_ident_settle_quota','ds_ident_save_result']);
  assert.ok(!JSON.stringify(persisted).includes('9.99'));
});

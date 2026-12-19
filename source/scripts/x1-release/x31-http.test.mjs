import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {runBlueCartCollection} from '../../src/lib/ident/bluecart-collection.server.mjs';
const binding={status:'dispatched',taskId:'a0000000-0000-0000-0000-000000000001',contextId:'a0000000-0000-0000-0000-000000000002',attempt:1,itemId:'123',gtin:'036000566178',title:'Synthetic pack 56 count',variantKey:'pack56',store:'01203',zoneKey:'store:01203',worker:'test'};
const response={request_info:{success:true,credits_used_this_request:1},request_parameters:{walmart_domain:'walmart.ca'},product:{item_id:'123',upc:'0036000566178',title:'Synthetic pack 56 count',buybox_winner:{price:26.98,currency:'CAD',seller:{name:'Walmart'},availability:{in_stock:true}}},location_info:{store_id:'1203'}};
async function scenario(mode){
 const events=[];const server=http.createServer((req,res)=>{
   const u=new URL(req.url,'http://127.0.0.1');
   events.push(u.pathname);
   if(u.searchParams.get('api_key')!=='lab-only'){res.writeHead(400).end();return;}
   res.setHeader('Content-Type','application/json');
   if(u.pathname==='/account'){res.end(JSON.stringify({account_info:{credits_remaining:10}}));return;}
   if(u.pathname!=='/request'||u.searchParams.get('store_id')!=='1203'||u.searchParams.get('item_id')!=='123'||u.searchParams.get('walmart_domain')!=='walmart.ca'){res.writeHead(400).end();return;}
   if(mode==='redirect'){res.writeHead(302,{location:'/forbidden'}).end();return;}
   if(mode==='http503'){res.writeHead(503).end('{}');return;}
   if(mode==='invalid-json'){res.end('{');return;}
   if(mode==='disconnect'){req.socket.destroy();return;}
   const body=structuredClone(response);if(mode==='unknown-cost')delete body.request_info.credits_used_this_request;
   if(mode==='wrong-store')body.location_info.store_id='999';res.end(JSON.stringify(body));
 });server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
   const origin=`http://127.0.0.1:${server.address().port}`;
   const result=await runBlueCartCollection({enabled:true,apiKey:'lab-only',worker:'test',gate:{prepare:async()=>{events.push('prepare');return binding},settle:async x=>{events.push(['settle',x.credits,x.known]);return true},publish:async x=>{events.push(['publish',x.proof.unit_price]);return {status:'opportunity_opened'}}},transport:async(raw,init)=>{
     const u=new URL(raw);assert.equal(u.origin,'https://api.bluecartapi.com');assert.equal(init.redirect,'error');assert.ok(['/account','/request'].includes(u.pathname));
     return fetch(origin+u.pathname+u.search,{...init,signal:AbortSignal.timeout(3000),redirect:'error'});
   }});
   return {events,result};
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
test('real loopback HTTP: exactly one detail, settle before publication',async()=>{const {result,events}=await scenario('ok');assert.equal(result.status,'opportunity_opened');assert.deepEqual(events,['/account','prepare','/request',['settle',1,true],['publish',26.98]])});
for(const mode of ['redirect','http503','invalid-json','disconnect','unknown-cost'])test(`real loopback HTTP: ${mode} preserves uncertain reservation and never retries`,async()=>{const {result,events}=await scenario(mode);assert.equal(result.status,'billing_uncertain');assert.deepEqual(events,['/account','prepare','/request',['settle',null,false]])});
test('real loopback HTTP: wrong store is settled but never published',async()=>{const {result,events}=await scenario('wrong-store');assert.equal(result.status,'price_rejected');assert.deepEqual(events,['/account','prepare','/request',['settle',1,true]])});

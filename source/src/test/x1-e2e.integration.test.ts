// @vitest-environment node
// Historical public schema + real PostgREST; synthetic auth/receipts and no external transport.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { normalizeReceipt, receiptExtractionSchema } from '@/lib/receipt-engine';
import { identifyReceiptProducts } from '@/lib/product-identity.server';
import { processPriceAutomation } from '@/lib/automation.server';
import { verifyAndAssess } from '@/lib/price-verify.server';
import type { Evidence } from '@/lib/price-verify';
import { recordPayment, transitionClaim, walletFor } from '@/lib/refund-engine.server';
import { assertActiveSession } from '@/lib/x1-session';

const enabled = process.env['DEALSCAN_X29_ISOLATED'] === '1';
describe.skipIf(!enabled).sequential('X1 0029 historical-schema synthetic integration', () => {
  // Fixed loopback locations. No fallback to application env.
  const sql = postgres('postgresql://postgres@127.0.0.1:55449/dealscan_x29', { ssl: false, max: 2 });
  const origin = 'http://127.0.0.1:55450';
  const merchant = randomUUID(), product = randomUUID();
  const buyers = [{ price: 7, qty: 2, cents: 400 }, { price: 6, qty: 1, cents: 100 }, { price: 7.5, qty: 3, cents: 750 }].map(b => ({ ...b, user: randomUUID(), receipt: randomUUID(), analysis: randomUUID(), item: randomUUID(), session: randomUUID() }));
  const today = new Date().toISOString().slice(0,10);
  const yesterday = new Date(Date.now()-86400000).toISOString().slice(0,10);
  let externalAttempts = 0;
  let context = '', observation = '';
  let proof: Evidence;
  let admin: ReturnType<typeof createClient<Database>>;
  type Claim = { id: string; user_id: string; claimed_amount: string | number };
  let claims: Claim[] = [];
  const noExternal: typeof fetch = async () => { externalAttempts++; throw new Error('EXTERNAL_TRANSPORT_FORBIDDEN'); };
  const jwt = (role: string, sub?: string, session?: string) => {
    const secret = process.env['X29_LAB_JWT_SECRET'];
    if (!secret || secret.length < 32) throw new Error('missing isolated JWT secret');
    const enc = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const body = `${enc({alg:'HS256',typ:'JWT'})}.${enc({role,sub,session_id:session,exp:Math.floor(Date.now()/1000)+3600})}`;
    return `${body}.${createHmac('sha256',secret).update(body).digest('base64url')}`;
  };
  const client = (role: string, sub?: string, session?: string, fence?: {id:string;token:string}) => createClient<Database>(origin,jwt(role,sub,session),{
    auth:{persistSession:false,autoRefreshToken:false},
    global:{fetch:(input,init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== origin || !url.pathname.startsWith('/rest/v1/')) return noExternal(input,init);
      url.pathname=url.pathname.replace(/^\/rest\/v1/,'');
      const headers=new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((v,k)=>headers.set(k,v));
      if (fence) { headers.set('x-dealscan-job',fence.id); headers.set('x-dealscan-lease',fence.token); }
      return fetch(url,{...init,headers,redirect:'error'});
    }}
  });
  const rpc = async (c: ReturnType<typeof createClient<Database>>, name:string, args:Record<string,unknown>={}) => {
    const raw = c as unknown as { rpc(n:string,a:Record<string,unknown>):PromiseLike<{data:unknown;error:unknown}> };
    const r = await raw.rpc(name,args);
    if(r.error) throw new Error(`${name}: ${JSON.stringify(r.error)}`);
    return r.data;
  };
  beforeAll(async()=>{
    expect((await sql`select current_database() name`)[0]?.['name']).toBe('dealscan_x29');
    admin=client('service_role');
    // No provider controls enabled, no paid rate or budget added, no external endpoints configured.
    expect((await sql`select mode from ds_x1_identity_control where singleton`)[0]?.['mode']).toBe('paused');
    expect((await sql`select enabled from launch_pilot_control where singleton`)[0]?.['enabled']).toBe(false);
    await sql`insert into merchants(id,name,country) values(${merchant},'Synthetic retailer','CA')`;
    await sql`insert into products(id,gtin,name,quantity_label,source,license,origin) values(${product},'012345678905','Synthetic product','725 g','synthetic_test_only','test-only','dealscan_proprietary')`;
    await sql`insert into product_aliases(merchant_id,receipt_code,code_kind,gtin,product_id,status,descriptions,source) values(${merchant},'012345678905','receipt_code_12','012345678905',${product},'confirmed',ARRAY['Synthetic product 725 G'],'synthetic_test_only')`;
    await sql`insert into policies(external_id,merchant_id,country,currency,data,policy_status,automatic_eligibility_enabled) values('X29_SYNTHETIC_ONLY',${merchant},'CA','CAD',${sql.json({post_purchase:true,days:30,start:'purchase',channels:['store'],own_price:true,automatic_eligibility_enabled:true,exclusions:[],conditions:[]})},'test_only',true)`;
    for(const b of buyers){
      const total=Math.round(b.price*b.qty*100);
      const raw=receiptExtractionSchema.parse({rawText:`SYNTHETIC TEST ${b.price} x ${b.qty}`,merchant:{name:'Synthetic retailer',country:'CA',region:'QC',storeNumber:'1001'},purchase:{date:yesterday,time:'10:00',transactionNumber:b.receipt,currency:'CAD'},lines:[{lineNumber:1,kind:'product',description:'Synthetic product 725 G',merchantReference:'012345678905',upc:null,ean:null,sku:null,quantity:b.qty,unitPriceCents:Math.round(b.price*100),totalPriceCents:total}],totals:{subtotalCents:total,discountCents:null,couponCents:null,taxCents:0,depositCents:0,returnCents:null,totalCents:total},warnings:[]});
      const normalized=normalizeReceipt(raw);
      expect(normalized.reconciliation).toMatchObject({status:'balanced',differenceCents:0});
      await sql`insert into auth.users(id) values(${b.user})`;
      await sql`insert into auth.sessions(id,user_id,not_after) values(${b.session},${b.user},now()+interval '1 hour')`;
      await sql`insert into profiles(id,display_name) values(${b.user},'Synthetic buyer') on conflict (id) do nothing`;
      await sql`insert into receipts(id,user_id,file_hash,storage_path,mime_type,file_size,status,merchant_id,purchase_date,total_amount,currency) values(${b.receipt},${b.user},${b.receipt},${b.user+'/synthetic.png'},'image/png',1,'completed',${merchant},${yesterday},${total/100},'CAD')`;
      await sql`insert into receipt_analyses(id,receipt_id,user_id,status,extracted) values(${b.analysis},${b.receipt},${b.user},'completed',${sql.json(raw)})`;
      await sql`insert into receipt_items(id,analysis_id,receipt_id,user_id,line_number,line_kind,raw_description,normalized_description,merchant_reference,quantity,unit_price,total_price) values(${b.item},${b.analysis},${b.receipt},${b.user},1,'product','Synthetic product 725 G','SYNTHETIC PRODUCT 725 G','012345678905',${b.qty},${b.price},${total/100})`;
      expect(await rpc(admin,'ds_identity_enqueue',{p_analysis:b.analysis})).toBe(1);
      expect(await rpc(admin,'ds_identity_enqueue',{p_analysis:b.analysis})).toBe(0);
    }
  },60000);
  afterAll(async()=>{await sql.end();});
  it('executes the actual fenced identity and price-history modules over HTTP, once per receipt',async()=>{
    expect(await rpc(admin,'ds_x1_identity_claim')).toBeNull();
    await sql`select ds_x1_identity_set_mode('parallel_local')`;
    for(let i=0;i<buyers.length;i++){
      const j=await rpc(admin,'ds_x1_identity_claim') as {id:string;receipt_id:string;analysis_id:string;reference:string;lease_token:string};
      expect(j).toBeTruthy();
      const scoped=client('service_role',undefined,undefined,{id:j.id,token:j.lease_token});
      expect(await rpc(scoped,'ds_x1_identity_check_request',{p_id:j.id,p_token:j.lease_token})).toBe(true);
      const out=await identifyReceiptProducts(scoped,j.receipt_id,noExternal,{localOnly:true,reference:j.reference,analysisId:j.analysis_id,queueFenced:true,deferLearning:true});
      expect(out.metrics).toMatchObject({confirmed:1,aliasReused:1,externalLookups:0,aiCalls:0});
      expect(await rpc(admin,'ds_identity_finish',{p_id:j.id,p_token:j.lease_token,p_ok:true})).toBe(true);
      expect(await rpc(admin,'ds_identity_finish',{p_id:j.id,p_token:j.lease_token,p_ok:true})).toBe(false);
      const stale=await scoped.from('receipt_items').update({normalized_description:'FORBIDDEN'}).eq('receipt_id',j.receipt_id);
      expect(stale.error).not.toBeNull();
    }
    expect(await rpc(admin,'ds_x1_identity_claim')).toBeNull();
    await sql`select ds_x1_identity_set_mode('paused')`;
    expect((await sql`select count(*)::int n from ds_identity_jobs where state='done'`)[0]?.['n']).toBe(3);
    const contexts=await sql`select distinct price_context_id from receipt_items`;
    expect(contexts).toHaveLength(1);context=String(contexts[0]?.['price_context_id']);
    expect((await sql`select count(*)::int n from price_observations where kind='paid'`)[0]?.['n']).toBe(3);
    expect((await sql`select count(*)::int n from price_watches`)[0]?.['n']).toBe(3);
    expect(externalAttempts).toBe(0);
  },60000);
  it('authorizes synthetic watches and tests proof/price gates without dispatching providers',async()=>{
    // The identity path leaves variant blank; an independently verified synthetic variant is seeded here.
    await sql`update price_contexts set variant_key='synthetic-725g' where id=${context}`;
    for(const b of buyers){
      const watch=(await sql`select id from price_watches where receipt_id=${b.receipt}`)[0]?.['id'] as string;
      await sql`insert into monitoring_quota_periods(user_id,starts_at,ends_at,granted) values(${b.user},now()-interval '1 day',now()+interval '1 day',1)`;
      await sql`select authorize_monitoring_pilot(${b.user}::uuid,${watch}::uuid)`;
      expect((await sql`select pe38_activate_watch(${b.user}::uuid,${watch}::uuid) ok`)[0]?.['ok']).toBe(true);
      expect((await walletFor(admin,b.user)).receivedCents).toBe(0);
    }
    const c=(await sql`select c.*,p.gtin from price_contexts c join products p on p.id=c.product_id where c.id=${context}`)[0]!;
    proof={gtin:String(c['gtin']),variant_key:String(c['variant_key']),seller:String(c['seller']),zone_key:String(c['zone_key']),channel:String(c['channel']),currency:'CAD',unit_price:5,fetched_at:new Date().toISOString(),available:true,usage_rights:'internal_use_and_mutualization',kind:'advertised'};
    observation=randomUUID();
    await sql`insert into price_observations(id,observation_key,price_context_id,merchant_id,kind,source,license,usage_rights,identity_confirmed,observed_on,unit_price,currency,evidence) values(${observation},'X29_SYNTHETIC_PRICE',${context},${merchant},'advertised','synthetic_test_only','test-only','internal_use_and_mutualization',true,${today},5,'CAD',${sql.json(proof)})`;
    expect(await verifyAndAssess(admin,observation,{...proof,unit_price:4})).toMatchObject({verified:false,assessed:0});
    expect(await verifyAndAssess(admin,observation,{...proof,usage_rights:'internal_signal_only'})).toMatchObject({verified:false,assessed:0});
    const watch=(await sql`select id from price_watches limit 1`)[0]?.['id'] as string;
    // Modern publication path must NOT generate an opportunity from an unjournaled price.
    expect((await sql`select launch_open_opportunity(${observation}::uuid,${watch}::uuid) id`)[0]?.['id']).toBeNull();
    expect((await sql`select count(*)::int n from refund_claims`)[0]?.['n']).toBe(0);
    expect((await sql`select count(*)::int n from price_collection_tasks`)[0]?.['n']).toBe(0);
  },60000);
  it('X30 modern reviewed publication, three opportunities and declarations (synthetic settled dispatch)',async()=>{
    if (process.env['DEALSCAN_X30_RELEASE'] !== '1') throw new Error('release opt-in required');
    const rollback = new Error('X30 intentional rollback');
    try {
      await sql.begin(async tx=>{
        await tx.unsafe(readFileSync('scripts/x1-release/modern-publication.sql','utf8'));
        throw rollback;
      });
      throw new Error('X30 transaction unexpectedly committed');
    } catch(e) { if(e!==rollback) throw e; }
    expect((await sql`select count(*)::int n from pe22_dispatches`)[0]?.['n']).toBe(0);
    expect((await sql`select count(*)::int n from refund_opportunities`)[0]?.['n']).toBe(0);
    expect((await sql`select enabled from launch_pilot_control where singleton`)[0]?.['enabled']).toBe(false);
    console.log('X30_MODERN: synthetic settled dispatch; three opportunities 12.50 CAD; three declarations 12.50 CAD; wrong proof, expired rights, wrong owner and retry checked; all changes rolled back');
  },60000);
  it('verifies the synthetic observation through the legacy assessment path and prevents duplicate claims',async()=>{
    // This explicitly exercises legacy verified-price claims, not the modern reviewed online publication path.
    const a=await processPriceAutomation(admin,{});
    expect(a.collections).toMatchObject({enabled:false,claimed:0,externalCalls:0});
    expect(a.observations).toMatchObject({examined:1,verified:1,assessed:3,claims:3,failures:0});
    expect(await verifyAndAssess(admin,observation,proof)).toMatchObject({verified:true,reused:true,assessed:3,claims:0});
    expect((await sql`select count(*)::int n from price_verifications`)[0]?.['n']).toBe(1);
    claims=await sql<Claim[]>`select id,user_id,claimed_amount from refund_claims order by claimed_amount`;
    expect(claims.map(c=>Math.round(Number(c.claimed_amount)*100))).toEqual([100,400,750]);
    for(const b of buyers)expect((await walletFor(admin,b.user)).receivedCents).toBe(0);
  },60000);
  it('settles partial payments, retries and final payments through the real RPC and reconciles wallets',async()=>{
    for(const c of claims){
      const b=buyers.find(x=>x.user===c.user_id)!;
      for(const to of ['prepared','sent','accepted'] as const){await transitionClaim(admin,c.id,to);expect((await transitionClaim(admin,c.id,to)).changed).toBe(false);}
      const half=b.cents/200;
      expect((await walletFor(admin,b.user)).receivedCents).toBe(0);
      expect(await recordPayment(admin,c.id,'X29_PARTIAL',half)).toMatchObject({status:'partially_received',receivedCents:b.cents/2});
      expect(await recordPayment(admin,c.id,'X29_PARTIAL',half)).toMatchObject({receivedCents:b.cents/2});
      await expect(recordPayment(admin,c.id,'X29_PARTIAL',half+0.01)).rejects.toThrow();
      await expect(recordPayment(admin,c.id,'X29_EXCESS',b.cents/100)).rejects.toThrow();
      expect(await recordPayment(admin,c.id,'X29_FINAL',half)).toMatchObject({status:'fully_received',receivedCents:b.cents});
      expect(await recordPayment(admin,c.id,'X29_FINAL',half)).toMatchObject({status:'fully_received',receivedCents:b.cents});
      expect(await walletFor(admin,b.user)).toMatchObject({receivedCents:b.cents,potentialCents:0,withdrawableCents:0,reconciliationPendingCount:0});
    }
    expect((await sql`select count(*)::int n from refund_payments`)[0]?.['n']).toBe(6);
    expect((await sql`select count(*)::int n from audit_log where action='refund.payment_recorded'`)[0]?.['n']).toBe(6);
    expect((await sql`select sum(amount)::float8 amount from refund_payments`)[0]?.['amount']).toBe(12.5);
  },60000);
  it('denies cross-user writes and financial RPCs, verifies active session and revocation',async()=>{
    for(const b of buyers){
      const own=client('authenticated',b.user,b.session);
      const check=()=>own.rpc('receipt_session_active');
      await expect(assertActiveSession(check)).resolves.toBeUndefined();
      const receipts=await own.from('receipts').select('id,user_id');
      expect(receipts.error).toBeNull();expect(receipts.data).toEqual([{id:b.receipt,user_id:b.user}]);
      const payments=await own.from('refund_payments').select('user_id');
      expect(payments.error).toBeNull();expect(payments.data).toHaveLength(2);expect(payments.data?.every(p=>p.user_id===b.user)).toBe(true);
      const other=claims.find(c=>c.user_id!==b.user)!;
      expect((await own.from('refund_payments').insert({claim_id:other.id,user_id:b.user,payment_ref:'FORBIDDEN',amount:1})).error).not.toBeNull();
      await expect(rpc(own,'ds_x1_record_payment',{p_claim:other.id,p_reference:'FORBIDDEN',p_amount:1})).rejects.toThrow();
      const profile=await own.from('profiles').update({display_name:'Synthetic updated'}).eq('id',b.user).select('display_name');
      expect(profile.error).toBeNull(); expect(profile.data).toEqual([{display_name:'Synthetic updated'}]);
      expect((await own.from('profiles').update({id:b.user}).eq('id',b.user)).error).not.toBeNull();
      // Direct HTTP access must not bypass the server's deletion/ownership and session guards.
      const deletion=await own.from('receipts').delete().eq('id',b.receipt);
      expect(deletion.error).not.toBeNull();
      expect((await own.from('receipt_knowledge').select('id')).error).not.toBeNull();
      expect((await own.from('receipt_items').select('id')).data).toEqual([{id:b.item}]);
      await sql`update auth.sessions set not_after=now()-interval '1 second' where id=${b.session}`;
      await expect(assertActiveSession(check)).rejects.toThrow();
      const revokedReceipts=await own.from('receipts').select('id');
      expect(revokedReceipts.error).toBeNull(); expect(revokedReceipts.data).toEqual([]);
      const revokedItems=await own.from('receipt_items').select('id');
      expect(revokedItems.error).toBeNull(); expect(revokedItems.data).toEqual([]);
      const revokedPayments=await own.from('refund_payments').select('id');
      expect(revokedPayments.error).toBeNull(); expect(revokedPayments.data).toEqual([]);
    }
    expect(externalAttempts).toBe(0);
    expect((await sql`select count(*)::int n from refund_payments`)[0]?.['n']).toBe(6);
    expect((await sql`select count(*)::int n from pe22_dispatches`)[0]?.['n']).toBe(0);
    expect((await sql`select count(*)::int n from ds_ident_attempt`)[0]?.['n']).toBe(0);
    console.log('X29_MEASUREMENTS',JSON.stringify({syntheticReceipts:3,identityJobs:3,verifiedPrices:1,claims:3,payments:6,receivedCAD:12.5,externalAttempts}));
  },60000);
});

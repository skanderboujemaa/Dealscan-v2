// @vitest-environment node
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { createClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import { normalizeReceipt, receiptExtractionSchema } from '@/lib/receipt-engine';
import { identifyReceiptProducts } from '@/lib/product-identity.server';
import { verifyAndAssess } from '@/lib/price-verify.server';
import { processPriceAutomation } from '@/lib/automation.server';
import { recordPayment, transitionClaim, walletFor } from '@/lib/refund-engine.server';

// Explicit opt-in. Never fall back to the project's Cloud URL or credentials.
const enabled = process.env['DEALSCAN_ISOLATED_TEST'] === '1';
describe.skipIf(!enabled).sequential('Moteur réel — PostgreSQL isolé + PostgREST local', () => {
  const sql = postgres('postgresql://test_admin@127.0.0.1:55439/dealscan_isolated_test', { ssl: false, max: 2 });
  const users = [randomUUID(), randomUUID(), randomUUID()];
  const receipts: string[] = [];
  let snapshot: Record<string, Record<string, postgres.JSONValue>[]>;
  let sourceId: string, merchant: string, context: string, product: string, observation: string;
  let evidence: Parameters<typeof verifyAndAssess>[2];
  let admin: ReturnType<typeof createClient<Database>>;
  let claims: { id: string; user_id: string; claimed_amount: number }[];
  let identityMetrics: unknown;
  const day = new Date().toISOString().slice(0, 10);
  const jwt = (role: string, sub?: string) => {
    const key = readFileSync('/tmp/dealscan-integration/jwt-key', 'utf8');
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ role, sub, exp: Math.floor(Date.now()/1000)+3600 })}`;
    return `${head}.${createHmac('sha256', key).update(head).digest('base64url')}`;
  };
  const client = (role: string, sub?: string) => createClient<Database>('http://127.0.0.1:55440', jwt(role, sub), { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (input, init) => { const url = new URL(String(input)); if(url.origin !== 'http://127.0.0.1:55440') throw new Error('Non-local request forbidden'); url.pathname=url.pathname.replace(/^\/rest\/v1/, ''); return fetch(url, init); } } });
  beforeAll(async () => {
    expect((await sql`select current_database() as name`)[0]!['name']).toBe('dealscan_isolated_test');
    snapshot = JSON.parse(readFileSync('/tmp/dealscan-integration/snapshot.json', 'utf8'));
    // This database has no auth accounts: signed test subjects exercise the copied RLS.
    // Only auth.users foreign keys are omitted in the local schema, never in Cloud.
    await sql`truncate public.refund_payments, public.refund_claims, public.eligibility_assessments, public.price_verifications, public.price_signals, public.price_watches, public.price_observations, public.job_events, public.jobs, public.receipt_items, public.receipt_analyses, public.receipts, public.price_contexts, public.product_aliases, public.products, public.product_source_lookups, public.receipt_knowledge, public.policies, public.merchants cascade`;
    for (const table of ['merchants', 'products', 'product_aliases', 'product_source_lookups', 'receipt_knowledge', 'receipts', 'receipt_analyses', 'receipt_items']) {
      for (const row of snapshot[table]!) { if(table==='receipt_items') row['price_context_id']=null; await sql`insert into ${sql(table)} select * from jsonb_populate_record(null::${sql(table)}, ${sql.json(row)})`; }
    }
    sourceId = String(snapshot['receipts']![0]!['id']); merchant = String(snapshot['merchants']![0]!['id']);
    await sql`insert into policies(external_id,merchant_id,country,currency,data,policy_status,automatic_eligibility_enabled) values('SYNTHETIC_TEST_ONLY',${merchant},'CA','CAD',${sql.json({ post_purchase:true, days:30, start:'purchase', channels:['in_store'], own_price:true, automatic_eligibility_enabled:true, exclusions:[], conditions:[] })},'test_only',true)`;
    admin = client('service_role');
  }, 30000);
  afterAll(async () => { await sql.end(); });

  it('réutilise les 70 lignes du ticket réel et les connaissances sans OCR ni recherche', async () => {
    const normalized = normalizeReceipt(receiptExtractionSchema.parse(snapshot['receipt_analyses']![0]!['extracted']));
    expect(normalized.lines).toHaveLength(70);
    expect(normalized.totals.totalCents).toBe(21361);
    expect(normalized.reconciliation['status']).toBe('balanced');
    const noExternal: typeof fetch = async () => { throw new Error('EXTERNAL_CALL_FORBIDDEN'); };
    const first = await identifyReceiptProducts(admin, sourceId, noExternal);
    identityMetrics = first.metrics;
    expect(first.metrics).toMatchObject({ aiCalls:0, externalLookups:0, aliasReused:19, confirmed:7 });
    const before = await sql`select count(*)::int as n from price_observations`;
    const second = await identifyReceiptProducts(admin, sourceId, noExternal);
    expect(second.metrics.externalLookups).toBe(0);
    expect((await sql`select count(*)::int as n from price_observations`)[0]!['n']).toBe(before[0]!['n']);
    expect((await sql`select count(*)::int as n from price_observations where kind<>'paid'`)[0]!['n']).toBe(0);
    const selected = (await sql`select * from receipt_items where receipt_id=${sourceId} and raw_description='NUTELLA 725G'`)[0]!;
    context = String(selected['price_context_id']); product = String(selected['product_id']);
    expect(context).toBeTruthy();
    // Exclude the source's unknown quantities from the synthetic three-buyer scenario.
    await sql`update price_watches set identity_confirmed=false where receipt_id=${sourceId}`;
    for (let k=0;k<3;k++) {
      const rid=randomUUID(), aid=randomUUID(); receipts.push(rid);
      const r={...snapshot['receipts']![0]!,id:rid,user_id:users[k]!,file_hash:`SYNTHETIC_TEST_${k}`,storage_path:`SYNTHETIC_TEST/${k}`,source:'synthetic_test_only',normalized_data:null};
      await sql`insert into receipts select * from jsonb_populate_record(null::receipts, ${sql.json(r)})`;
      await sql`insert into receipt_analyses select * from jsonb_populate_record(null::receipt_analyses, ${sql.json({...snapshot['receipt_analyses']![0]!,id:aid,receipt_id:rid,user_id:users[k]!})})`;
      await sql`insert into receipt_items select * from jsonb_populate_record(null::receipt_items, ${sql.json({...selected,id:randomUUID(),analysis_id:aid,receipt_id:rid,user_id:users[k]!,line_number:1,quantity:[2,1,3][k]!,unit_price:[7,6,7.5][k]!,total_price:[14,6,22.5][k]!})})`;
      const result = await identifyReceiptProducts(admin,rid,noExternal);
      expect(result.metrics).toMatchObject({ externalLookups:0, aiCalls:0, aliasReused:1, contextsShared:1 });
    }
    const originalContext=context; context=randomUUID();
    await sql`insert into price_contexts(id,context_key,merchant_id,product_id,variant_key,country,currency,seller,zone_key,channel,is_complete) select ${context},'SYNTHETIC_TEST_ONLY',merchant_id,product_id,'SYNTHETIC_725G',country,currency,seller,zone_key,channel,is_complete from price_contexts where id=${originalContext}`;
    await sql`update receipt_items set price_context_id=${context} where receipt_id in ${sql(receipts)}`;
    await sql`update price_watches set price_context_id=${context} where receipt_id in ${sql(receipts)}`;
    expect((await sql`select count(*)::int as n from price_watches where price_context_id=${context} and identity_confirmed and status='watching'`)[0]!['n']).toBe(3);
  });

  it('planifie une tâche mutualisée, détecte trois baisses et apprend puis clôture automatiquement', async () => {
    await sql`select plan_price_watch(${day}::date)`;
    await sql`select plan_price_watch(${day}::date)`;
    const key=`price_collect:${context}:${day}`;
    expect((await sql`select count(*)::int as n from jobs where idempotency_key=${key}`)[0]!['n']).toBe(1);
    const c=(await sql`select c.*,p.gtin from price_contexts c join products p on p.id=c.product_id where c.id=${context}`)[0]!;
    evidence={gtin:c['gtin'],variant_key:c['variant_key'],seller:c['seller'],zone_key:c['zone_key'],channel:c['channel'],currency:'CAD',unit_price:5,fetched_at:new Date().toISOString(),available:true,usage_rights:'internal_use_and_mutualization',kind:'advertised'};
    observation=randomUUID();
    await sql`insert into price_observations(id,observation_key,price_context_id,merchant_id,kind,source,license,usage_rights,identity_confirmed,observed_on,unit_price,currency,evidence) values(${observation},'SYNTHETIC_TEST_ONLY',${context},${merchant},'advertised','synthetic_test_only','synthetic_test_only','internal_use_and_mutualization',true,${day},5,'CAD',${sql.json(evidence)})`;
    await sql`update price_observations set unit_price=unit_price where id=${observation}`;
    expect((await sql`select count(*)::int as n from price_signals where observation_id=${observation}`)[0]!['n']).toBe(3);
    expect((await sql`select status from jobs where idempotency_key=${key}`)[0]!['status']).toBe('completed');
    expect((await sql`select content from receipt_knowledge where knowledge_type='price_source' and scope_key=${`synthetic_test_only:${context}`}`)[0]!['content'].usage_rights).toBe('internal_use_and_mutualization');
    const planned=(await sql`select plan_price_watch(${day}::date) as result`)[0]!['result'];
    expect(planned).toMatchObject({external_calls:0,ai_calls:0,cost_usd:0});
    expect(planned.contexts_reused).toBeGreaterThan(0);
    for (const user of users) expect((await walletFor(admin,user)).receivedCents).toBe(0);
  });

  it('une observation autorisée déclenche automatiquement vérification, trois décisions et trois demandes', async () => {
    const automatic=await processPriceAutomation(admin,{});
    expect(automatic.collections).toMatchObject({enabled:false,claimed:0,externalCalls:0});
    expect(automatic.observations).toMatchObject({examined:1,verified:1,assessed:3,claims:3});
    const verifiedAt=(await sql`select verified_at from price_verifications where observation_id=${observation}`)[0]!['verified_at'];
    for(let n=0;n<3;n++) expect((await verifyAndAssess(admin,observation,evidence)).verified).toBe(true);
    expect((await sql`select verified_at from price_verifications where observation_id=${observation}`)[0]!['verified_at']).toEqual(verifiedAt);
    expect((await sql`select count(*)::int as n from price_verifications where observation_id=${observation}`)[0]!['n']).toBe(1);
    const decisions=await sql`select a.status,a.potential_amount from eligibility_assessments a join price_watches w on w.id=a.watch_id where w.receipt_id in ${sql(receipts)} order by a.potential_amount`;
    expect(decisions.map(d=>Number(d['potential_amount']))).toEqual([1,4,7.5]);
    expect(decisions.every(d=>d['status']==='eligible')).toBe(true);
    claims=await sql<{id:string;user_id:string;claimed_amount:number}[]>`select id,user_id,claimed_amount from refund_claims order by claimed_amount`;
    expect(claims).toHaveLength(3);
  });

  it('prépare, accepte, verse partiellement puis intégralement et rapproche les Wallets', async () => {
    for(const cl of claims) {
      for(const state of ['prepared','sent','accepted'] as const) {
        await transitionClaim(admin,cl['id'],state);
        expect((await transitionClaim(admin,cl['id'],state)).changed).toBe(false);
      }
      expect((await walletFor(admin,cl['user_id'])).receivedCents).toBe(0);
      const amount=Number(cl.claimed_amount), half=amount/2;
      for(let n=0;n<3;n++) expect((await recordPayment(admin,cl['id'],'SYNTHETIC_PARTIAL',half))['status']).toBe('partially_received');
      expect((await walletFor(admin,cl['user_id'])).receivedCents).toBe(Math.round(half*100));
      for(let n=0;n<3;n++) expect((await recordPayment(admin,cl['id'],'SYNTHETIC_FINAL',half))['status']).toBe('fully_received');
      expect(await walletFor(admin,cl['user_id'])).toMatchObject({receivedCents:Math.round(amount*100),potentialCents:0,withdrawableCents:0});
    }
    expect((await sql`select count(*)::int as n from refund_payments`)[0]!['n']).toBe(6);
    const learned=(await sql`select content from receipt_knowledge where knowledge_type='refund_outcome'`)[0]!['content'];
    expect(learned.outcomes).toHaveLength(6);
  });

  it('isole les tickets, demandes, versements et tâches de chaque sujet signé', async () => {
    for(const user of users) {
      const own=client('authenticated',user);
      for(const table of ['receipts','refund_claims','refund_payments','receipt_items','jobs'] as const) {
        const result=await own.from(table).select('user_id');
        expect(result.error).toBeNull();
        expect(result.data!.length).toBeGreaterThan(0);
        expect(result.data!.every(row=>row['user_id']===user)).toBe(true);
      }
      const shared=await own.from('products').select('id').eq('id',product);
      expect(shared.data).toHaveLength(1);
      const denied=await own.from('refund_payments').insert({claim_id:claims[0]!['id'],user_id:user,payment_ref:'FORBIDDEN',amount:1});
      expect(denied.error).not.toBeNull();
    }
    const anonymous=await client('anon').from('refund_claims').select('*');
    expect(anonymous.error || anonymous.data?.length===0).toBeTruthy();
  });

  it('reprend une tâche interrompue avec bail expiré et empêche une seconde prise', async () => {
    await sql`insert into engine_controls(engine_key) values('receipt_worker') on conflict do nothing`;
    const id=randomUUID();
    await sql`insert into jobs(id,kind,status,user_id,receipt_id,checkpoint,lease_owner,lease_expires_at) values(${id},'receipt_ocr','running',${users[0]!},${receipts[0]!},'ocr_completed','old_worker',now()-interval '1 minute')`;
    const first=await admin.rpc('claim_receipt_jobs',{p_worker:'test_worker',p_batch_size:1,p_lease_seconds:60});
    expect(first.error).toBeNull(); expect(first.data).toHaveLength(1);
    expect(first.data![0]!).toMatchObject({id,checkpoint:'ocr_completed',attempts:1});
    expect((await admin.rpc('claim_receipt_jobs',{p_worker:'other_worker',p_batch_size:1,p_lease_seconds:60})).data).toHaveLength(0);
    await sql`update jobs set status='completed',completed_at=now(),lease_owner=null,lease_expires_at=null where id=${id}`;
    console.log('MEASUREMENTS',JSON.stringify({identityMetrics,syntheticBuyers:3,verifications:1,claims:3,payments:6,refundsCAD:[1,4,7.5],externalCalls:0,aiCalls:0}));
  });
});

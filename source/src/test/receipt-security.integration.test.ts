// @vitest-environment node
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import postgres from 'postgres';
import { readFileSync } from 'node:fs';
const enabled = process.env['DEALSCAN_ISOLATED_TEST'] === '1';
describe.skipIf(!enabled).sequential('Sécurité ciblée — PostgreSQL local uniquement', () => {
  const sql = postgres('postgresql://test_admin@127.0.0.1:55439/dealscan_isolated_test', {ssl:false,max:1});
  const a='10000000-0000-4000-8000-000000000001', b='10000000-0000-4000-8000-000000000002';
  const sid='20000000-0000-4000-8000-000000000001';
  beforeAll(async () => {
    expect((await sql`select current_database() as name`)[0]!['name']).toBe('dealscan_isolated_test');
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS auth.sessions(id uuid primary key,user_id uuid,not_after timestamptz);
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claims',true)::jsonb $$;
      CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT auth.jwt()->>'role' $$;
      CREATE TABLE IF NOT EXISTS storage.objects(bucket_id text,name text);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      GRANT USAGE ON SCHEMA storage,auth TO authenticated,service_role;
      GRANT SELECT ON storage.objects TO authenticated;
      DROP POLICY IF EXISTS "receipts own read" ON storage.objects;
      CREATE POLICY "receipts own read" ON storage.objects FOR SELECT TO authenticated USING(bucket_id='receipts' AND split_part(name,'/',1)=auth.uid()::text);
      DROP POLICY IF EXISTS "receipts active session required" ON storage.objects;`);
    await sql.unsafe(readFileSync('scripts/x1-security/fixtures/0013_private_receipt_access_and_role_scope.sql','utf8'));
  });
  afterAll(async()=>{await sql.end();});
  async function run(user:string,role:string,admin:boolean,active:boolean,action:(tx:postgres.TransactionSql)=>Promise<void>) {
    const rollback = new Error("rollback synthetic fixture");
    try { await sql.begin(async tx=>{
      await tx`insert into public.user_roles(user_id,role) values(${a},${admin?'admin':'user'}),(${b},'admin')`;
      await tx`insert into auth.sessions values(${sid},${user},null)`;
      await tx`insert into storage.objects values('receipts',${a+'/original.png'}),('receipts',${b+'/original.png'})`;
      if(!active) await tx`delete from auth.sessions where id=${sid}`;
      await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:user,role,session_id:sid})},true)`;
      await tx.unsafe(`SET LOCAL ROLE ${role}`);
      await action(tx);
      throw rollback;
    }); } catch (error) { if (error !== rollback) throw error; }
  }
  it('utilisateur A: propre rôle visible, rôle B non divulgué',async()=>run(a,'authenticated',false,true,async tx=>{
    const [r]=await tx`select has_role(${a},'user') as own,has_role(${b},'admin') as other`;
    expect(r).toMatchObject({own:true,other:false});
  }));
  it('utilisateur B: aucun accès aux rôles A lorsqu’il est ordinaire',async()=>run(b,'authenticated',false,true,async tx=>{
    // B is made ordinary inside this isolated transaction before assuming its role.
    await tx.unsafe('RESET ROLE'); await tx`update user_roles set role='user' where user_id=${b}`; await tx.unsafe('SET LOCAL ROLE authenticated');
    expect((await tx`select has_role(${a},'user') as allowed`)[0]!['allowed']).toBe(false);
  }));
  it('administration conservée',async()=>run(a,'authenticated',true,true,async tx=>{
    expect((await tx`select has_role(${b},'admin') as allowed`)[0]!['allowed']).toBe(true);
  }));
  it('serveur conservé',async()=>run(a,'service_role',false,true,async tx=>{
    expect((await tx`select has_role(${b},'admin') as allowed`)[0]!['allowed']).toBe(true);
  }));
  it('A ne lit que son document, B ne lit pas celui de A',async()=>{
    await run(a,'authenticated',false,true,async tx=>expect(await tx`select name from storage.objects`).toEqual([{name:a+'/original.png'}]));
    await run(b,'authenticated',false,true,async tx=>expect(await tx`select name from storage.objects`).toEqual([{name:b+'/original.png'}]));
  });
  it('session invalidée: ancien jeton et document refusés',async()=>run(a,'authenticated',false,false,async tx=>{
    expect((await tx`select receipt_session_active() as active`)[0]!['active']).toBe(false);
    expect(await tx`select name from storage.objects`).toEqual([]);
  }));
});

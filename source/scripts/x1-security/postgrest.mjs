import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
const url='http://127.0.0.1:55440';
const secret=process.env.X1_LAB_JWT_SECRET;
assert(secret && secret.length>=32, 'Missing local JWT secret');
const a='10000000-0000-4000-8000-000000000001';
const b='10000000-0000-4000-8000-000000000002';
const sidA='20000000-0000-4000-8000-000000000001';
const sidB='20000000-0000-4000-8000-000000000002';
function sign(role,sub,session_id,exp=Math.floor(Date.now()/1000)+300,key=secret){
  const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
  const body=`${encode({alg:'HS256',typ:'JWT'})}.${encode({role,sub,session_id,exp})}`;
  return `${body}.${createHmac('sha256',key).update(body).digest('base64url')}`;
}
async function call(path,token,body,profile='public'){
  const headers={'Accept-Profile':profile,'Content-Profile':profile};
  if(token) headers.Authorization=`Bearer ${token}`;
  if(body!==undefined) headers['Content-Type']='application/json';
  const r=await fetch(url+path,{headers,method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(5000)});
  return {status:r.status,ok:r.ok,body:await r.json()};
}
const A=sign('authenticated',a,sidA), B=sign('authenticated',b,sidB), wrong=sign('authenticated',a,sidB), service=sign('service_role');
async function eq(label,path,token,body,expected,profile){const r=await call(path,token,body,profile);assert(r.ok,`${label}: HTTP ${r.status}`);assert.deepEqual(r.body,expected,label);console.log('PASS',label);}
async function denied(label,path,token,body){const r=await call(path,token,body);assert([401,403,404].includes(r.status),`${label}: unexpected HTTP ${r.status}`);console.log('PASS',label);}
await eq('active signed session','/rpc/receipt_session_active',A,{},true);
await eq('expired session','/rpc/receipt_session_active',B,{},false);
await eq('another subject session','/rpc/receipt_session_active',wrong,{},false);
await eq('ordinary user own role','/rpc/has_role',A,{_user_id:a,_role:'user'},true);
await eq('ordinary user cannot inspect other role','/rpc/has_role',A,{_user_id:b,_role:'admin'},false);
await eq('server role retained','/rpc/has_role',service,{_user_id:b,_role:'admin'},true);
await eq('private storage own object only','/objects?select=name',A,undefined,[{name:`${a}/original.png`}],'storage');
await eq('expired session cannot read storage','/objects?select=name',B,undefined,[],'storage');
await eq('wrong subject session cannot read storage','/objects?select=name',wrong,undefined,[],'storage');
await denied('anonymous cannot execute session RPC','/rpc/receipt_session_active',null,{});
await denied('anonymous cannot inspect roles','/rpc/has_role',null,{_user_id:a,_role:'user'});
await denied('tampered JWT','/rpc/receipt_session_active',sign('authenticated',a,sidA,undefined,'bad-key'),{});
await denied('expired JWT','/rpc/receipt_session_active',sign('authenticated',a,sidA,Math.floor(Date.now()/1000)-120),{});
console.log('PASS 13 HTTP checks; synthetic auth/storage fixture, not full Cloud schema');

import { runPersistedShadow, type ShadowRpc } from './pe364-journal.server';
import type { Facts } from './pe364-unified';
// Only advisory reads + journal CAS. No provider or cache evidence is fabricated.
export function devFacts(raw: unknown, id: string, clock: number): Facts {
 if (!Number.isSafeInteger(clock)||clock<0) throw Error('invalid clock');
 const base: Facts={watch:null,previous:null,now:clock,volatility:'normal',maxIntervalMs:3600000,cache:null,request:null,routes:[],availableMicros:0n,minReliabilityBps:10000,state:'unsent',cancellationConfirmed:false,authorized:false};
 if(raw===null)return base;
 if(!raw||typeof raw!=='object')throw Error('invalid facts');
 const r=raw as Record<string,unknown>;
 const validTime=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
 if(r['id']!==id||typeof r['revision']!=='string'||!/^\d+$/.test(r['revision'])||!Number.isSafeInteger(Number(r['revision']))||Number(r['revision'])<1||!validTime(r['now_ms'])||!validTime(r['deadline_ms'])||!validTime(r['due_ms'])||typeof r['authorized']!=='boolean')throw Error('invalid DEV facts');
 if(r['context']===null)return {...base,now:r['now_ms']};
 if(typeof r['context']!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(r['context']))throw Error('invalid context');
 const active=r['authorized']===true&&['not_monitored','watching'].includes(String(r['status']));
 return {...base,now:r['now_ms'],authorized:active,watch:{id,revision:Number(r['revision']),context:r['context'],active,deadline:r['deadline_ms'],dueAt:r['due_ms']}};
}
export async function runDevShadow(rpc:ShadowRpc,limit=100){
 return runPersistedShadow(rpc,async id=>{const r=await rpc('pe37_watch_facts',{p_id:id});if(r.error)throw Error('DEV facts failed');return devFacts(r.data,id,Date.now());},limit);
}

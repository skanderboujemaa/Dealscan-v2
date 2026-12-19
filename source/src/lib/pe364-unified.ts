import { incremental,nextDue,cacheUsable,route,recovery,type WatchState,type Cursor,type CachePrice,type CacheRequest,type Route } from './pe363-intelligence';
export type Facts={watch:WatchState|null;previous:Cursor|null;now:number;volatility:'high'|'normal'|'low';maxIntervalMs:number;cache:CachePrice|null;request:CacheRequest|null;routes:readonly Route[];availableMicros:bigint;minReliabilityBps:number;state:'unsent'|'dispatched'|'uncertain'|'settled';cancellationConfirmed:boolean;authorized:boolean};
export type Decision={mode:'shadow';action:'remove'|'unchanged'|'cache'|'route'|'blocked'|'reconcile'|'closed';provider:string|null;nextDue:number};
export function decide(f:Facts):Decision {
 const result=(action:Decision['action'],nextDue:number,provider:string|null=null):Decision=>({mode:'shadow',action,provider,nextDue});
 if(!Number.isSafeInteger(f.now)||f.now<0)throw Error('invalid now');
 const fallback=f.now+3600000;
 const rec=recovery(f.state,f.cancellationConfirmed,f.authorized);
 if(rec==='reconcile'||rec==='closed')return result(rec,fallback);
 if(!f.watch||!f.authorized||!f.watch.active||f.watch.deadline<=f.now)return result('remove',fallback);
 const w=f.watch;
 const change=incremental([w],new Map(f.previous?[[w.id,f.previous]]:[]),f.now);
 const due=nextDue(f.now,w.deadline,f.volatility,f.maxIntervalMs)??fallback;
 if(change.unchanged.length)return result('unchanged',Math.min(w.dueAt,due));
 if(rec!=='replan')return result('blocked',due);
 if(f.cache&&f.request&&f.request.context===w.context&&f.request.now===f.now&&f.request.deadline===w.deadline&&cacheUsable(f.cache,f.request))return result('cache',due);
 const selected=route(f.routes,w.context,f.availableMicros,f.minReliabilityBps);
 return selected?result('route',due,selected.id):result('blocked',due);
}
export type JournalPort={batch(limit:number):Promise<readonly {watch_id:string;revision:string}[]>;facts(id:string):Promise<Facts>;save(id:string,revision:string,decision:Decision,due:string):Promise<boolean>};
/** Bounded shadow pass. A failed read/save never triggers external work. The SQL CAS is authoritative. */
export async function runShadowPass(port:JournalPort,limit=100){
 if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw Error('invalid limit');
 const rows=await port.batch(limit);if(rows.length>limit)throw Error('oversized batch');
 let saved=0,stale=0,failed=0; const seen=new Set<string>();
 for(const row of rows){try{if(seen.has(row.watch_id)||!row.watch_id||!/^\d+$/.test(row.revision))throw Error('invalid journal row');seen.add(row.watch_id);const f=await port.facts(row.watch_id);if(f.watch&&f.watch.id!==row.watch_id)throw Error('wrong watch');const d=decide(f);if(await port.save(row.watch_id,row.revision,d,new Date(Math.max(d.nextDue,f.now+1000)).toISOString())===true)saved++;else stale++;}catch{failed++;}}
 return {saved,stale,failed};
}

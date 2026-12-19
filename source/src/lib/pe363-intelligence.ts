/** Pure advisory policy. Trusted server snapshots only; never grants dispatch or publishes prices. */
export type WatchState = { id:string; revision:number; context:string; active:boolean; deadline:number; dueAt:number };
export type Cursor = { revision:number; context:string };
const time = (n:number) => Number.isSafeInteger(n) && n >= 0;
const valid = (s:string) => typeof s==='string' && s.length>0 && s.trim()===s;
/** Complete snapshot reconciliation: deletions and revocations must be processed, not merely skipped. */
export function incremental(snapshot:readonly WatchState[], previous:ReadonlyMap<string,Cursor>, now:number) {
 if(!time(now)) throw Error('invalid time');
 const seen=new Set<string>(), refresh:string[]=[], remove:string[]=[], unchanged:string[]=[];
 for(const w of snapshot){
  if(!valid(w.id)||!valid(w.context)||seen.has(w.id)||!time(w.revision)||!time(w.deadline)||!time(w.dueAt)||typeof w.active!=='boolean') throw Error('invalid snapshot');
  seen.add(w.id); const old=previous.get(w.id);
  if(old && w.revision<old.revision) throw Error('stale revision');
  if(!w.active||w.deadline<=now){if(old)remove.push(w.id);continue;}
  if(!old||old.revision!==w.revision||old.context!==w.context||w.dueAt<=now)refresh.push(w.id);else unchanged.push(w.id);
 }
 for(const id of previous.keys())if(!seen.has(id))remove.push(id);
 return {refresh,remove,unchanged};
}
/** Cadence never exceeds policy maximum or purchase deadline. null means expired. */
export function nextDue(now:number, deadline:number, volatility:'high'|'normal'|'low', maxIntervalMs:number):number|null {
 if(!time(now)||!time(deadline)||!time(maxIntervalMs)||maxIntervalMs===0||!['high','normal','low'].includes(volatility))throw Error('invalid cadence');
 if(deadline<=now)return null;
 const hour=3600000, remaining=deadline-now;
 const interval=remaining<=24*hour?hour:volatility==='high'?2*hour:volatility==='normal'?6*hour:24*hour;
 return now+Math.min(interval,maxIntervalMs,remaining);
}
export type CachePrice={context:string;owner:string;authorizationEpoch:string;observedAt:number;expiresAt:number;qualified:boolean;sharingAllowed:boolean;priceMinor:number};
export type CacheRequest={context:string;owner:string;authorizationEpoch:string;sharingAllowed:boolean;authorized:boolean;now:number;maxAgeMs:number;deadline:number};
/** Exact authoritative context; caller must recheck live authorization before use. */
export function cacheUsable(p:CachePrice,r:CacheRequest):boolean {
 return valid(p.context)&&p.context===r.context&&valid(p.owner)&&valid(r.owner)&&valid(r.authorizationEpoch)&&p.authorizationEpoch===r.authorizationEpoch&&r.authorized===true&&p.qualified===true&& (p.owner===r.owner||(p.sharingAllowed===true&&r.sharingAllowed===true))&&time(r.now)&&time(r.deadline)&&r.now<r.deadline&&time(r.maxAgeMs)&&time(p.observedAt)&&time(p.expiresAt)&&p.observedAt<=r.now&&r.now<p.expiresAt&&r.now-p.observedAt<=r.maxAgeMs&&Number.isSafeInteger(p.priceMinor)&&p.priceMinor>0;
}
export type Route={id:string;context:string;qualified:boolean;rights:boolean;healthy:boolean;balanceFresh:boolean;costMicros:bigint;reliabilityBps:number};
/** Cheapest eligible provider above caller's reliability floor; advisory only. */
export function route(options:readonly Route[], context:string, availableMicros:bigint, minReliabilityBps:number):Route|null {
 if(!valid(context)||typeof availableMicros!=='bigint'||availableMicros<0n||!time(minReliabilityBps)||minReliabilityBps>10000)throw Error('invalid routing input');
 const ids=new Set<string>();for(const o of options){if(!valid(o.id)||ids.has(o.id))throw Error('duplicate/invalid provider');ids.add(o.id);}
 return options.filter(o=>o.context===context&&o.qualified===true&&o.rights===true&&o.healthy===true&&o.balanceFresh===true&&typeof o.costMicros==='bigint'&&o.costMicros>=0n&&o.costMicros<=availableMicros&&time(o.reliabilityBps)&&o.reliabilityBps<=10000&&o.reliabilityBps>=minReliabilityBps).sort((a,b)=>a.costMicros<b.costMicros?-1:a.costMicros>b.costMicros?1:b.reliabilityBps-a.reliabilityBps||(a.id<b.id?-1:a.id>b.id?1:0))[0]??null;
}
/** Never retry ambiguous or dispatched requests. Retry unsent work only after authoritative cancellation. */
export function recovery(state:'unsent'|'dispatched'|'uncertain'|'settled', cancellationConfirmed:boolean, authorized:boolean):'replan'|'reconcile'|'closed'|'blocked' {
 if(state==='settled')return 'closed';
 if(state==='dispatched'||state==='uncertain')return 'reconcile';
 if(state==='unsent'&&cancellationConfirmed===true&&authorized===true)return 'replan';
 return 'blocked';
}

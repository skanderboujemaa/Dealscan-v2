import {inspect,day,type PlanRow,type PreviewRow} from './admission';
export type Job={key:string;day:string;context:string;owner:string;watchIds:string[];deadline:string;dispatch_allowed:false};
// Only per-owner grouping until cross-user rights and exact supplier identity are established.
export function schedule(owner:string,plan:readonly PlanRow[],rows:readonly PreviewRow[],today:string,complete:boolean,limit=15000):Job[][]{
 if(!day(today)||!Number.isInteger(limit)||limit<1||limit>15000)throw Error('invalid schedule');
 const ids=new Set(rows.map(r=>r.watch_id));
 if(plan.length!==rows.length||ids.size!==rows.length||plan.some(p=>!ids.has(p.watch_id)))throw Error('incomplete plan');
 const admitted=inspect(owner,plan,rows,today,complete); const by=new Map(rows.map(r=>[r.watch_id,r])); const groups=new Map<string,Job>();
 for(const a of admitted){if(!a.admitted)continue;const r=by.get(a.watch_id)!; const key=JSON.stringify([today,owner,r.context_id,r['context_key']]);let j=groups.get(key);if(!j){j={key,day:today,context:r.context_id,owner,watchIds:[],deadline:r.deadline,dispatch_allowed:false};groups.set(key,j);}j.watchIds.push(r.watch_id);if(r.deadline<j.deadline)j.deadline=r.deadline;}
 const sorted=[...groups.values()].sort((a,b)=>a.deadline.localeCompare(b.deadline)||a.key.localeCompare(b.key));const out:Job[][]=[];for(let i=0;i<sorted.length;i+=limit)out.push(sorted.slice(i,i+limit));return out;
}

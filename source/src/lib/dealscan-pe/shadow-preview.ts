import type {Job} from './scheduler';
export type Observation={context:string;owner:string;source:string;ref:string;observedAt:string;expiresAt:string;priceCents:bigint;conflict:boolean;retentionAllowed:boolean};
export type Budget={watchId:string;cap:bigint;used:bigint};
const timestamp=(s:string)=>/(Z|[+-]\d\d:\d\d)$/.test(s)?Date.parse(s):NaN;
export function cachedPrice(job:Job,rows:readonly Observation[],now:string,source:string,ref:string){
 const t=timestamp(now);if(!Number.isFinite(t)||!source||!ref)throw Error('invalid query');
 const matching=rows.filter(r=>r.context===job.context&&r.owner===job.owner&&r.source===source&&r.ref===ref);
 if(matching.some(r=>!Number.isFinite(timestamp(r.observedAt))||!Number.isFinite(timestamp(r.expiresAt))))return null;
 const sorted=matching.filter(r=>timestamp(r.observedAt)<=t).sort((a,b)=>timestamp(b.observedAt)-timestamp(a.observedAt));const latest=sorted[0];
 if(!latest||!latest.retentionAllowed||latest.conflict||latest.priceCents<=0n||timestamp(latest.expiresAt)<=t||t-timestamp(latest.observedAt)>86400000)return null;
 if(sorted.some(r=>timestamp(r.observedAt)===timestamp(latest.observedAt)&&(r.priceCents!==latest.priceCents||r.conflict||!r.retentionAllowed)))return null;
 return latest;
}
export function previewBudget(job:Job,budgets:readonly Budget[],upper:bigint|null){
 const blocked=(reason:string)=>({reason,allocations:[],dispatch_allowed:false as const});
 if(upper===null||upper<0n)return blocked('unknown_cost');const ids=[...job.watchIds].sort();if(!ids.length||new Set(ids).size!==ids.length)return blocked('invalid_watches');const by=new Map(budgets.map(b=>[b.watchId,b]));if(by.size!==budgets.length)return blocked('duplicate_budget');
 const n=BigInt(ids.length);const allocations=ids.map((watchId,i)=>({watchId,amount:upper/n+(BigInt(i)<upper%n?1n:0n)}));
 for(const a of allocations){const b=by.get(a.watchId);if(!b)return blocked('missing_budget');if(b.cap<0n||b.cap>5000n||b.used<0n||b.used>b.cap||b.used+a.amount>b.cap)return blocked('budget_exceeded');}
 return {reason:'simulation_only',allocations,dispatch_allowed:false as const};
}

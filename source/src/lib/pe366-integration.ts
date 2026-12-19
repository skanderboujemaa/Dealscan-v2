import {decide,type Facts,type Decision} from './pe364-unified';
import {publishSimulated,type LabPurchase,type LabPublication} from './pe365-lab';
import type {NativeTask,NativeReading} from './pe23-worker';
export type Job={revision:string;purchase:LabPurchase;facts:Facts;task:NativeTask|null;reading:NativeReading|null};
export type IntegrationPort={jobs(limit:number):Promise<readonly Job[]>;finish(job:Job,decision:Decision,publication:LabPublication|null):Promise<boolean>};
/** Isolated laboratory only: readings are already present, never fetched. No retries after ambiguous writes. */
export async function runIntegratedLab(port:IntegrationPort,limit=100){
 if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw Error('invalid limit');
 const rows=await port.jobs(limit);if(rows.length>limit)throw Error('oversized batch');
 const counts={published:0,decisions:0,refused:0,uncertain:0,failed:0};const seen=new Set<string>();
 for(const j of rows){try{
  const p=j.purchase,f=j.facts;
  if(seen.has(p.id)||!/^\d+$/.test(j.revision)||f.watch?.id!==p.id||f.watch.context!==p.context||f.watch.deadline!==p.deadline||f.authorized!==(p.authorized&&p.rights&&p.policyConfirmed))throw Error('inconsistent snapshot');seen.add(p.id);
  const d=decide(f);
  if(d.action!=='route'){try{if(await port.finish(j,d,null)===true)counts.decisions++;else counts.refused++;}catch{counts.uncertain++;}continue;}
  if(!j.task||!j.reading||j.task.provider!==d.provider){counts.refused++;continue;}
  const r=await publishSimulated(j.task,p,j.reading,f.now,v=>port.finish(j,d,v));
  if(r==='persisted')counts.published++;else if(r==='uncertain')counts.uncertain++;else counts.refused++;
 }catch{counts.failed++;}}
 return counts;
}

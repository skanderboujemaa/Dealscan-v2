import {runNativeTask,type NativeTask,type NativeReading,type NativePort} from './pe23-worker';
/** Simulated transport ONLY. No network implementation. The SQL lab rechecks the stored purchase. */
export type LabPurchase={id:string;context:string;gtin:string;store:string;authorized:boolean;rights:boolean;policyConfirmed:boolean;deadline:number};
export type LabPublication={task:string;purchase:string;context:string;gtin:string;store:string;priceCents:number;observedAt:string;qualified:true;settled:true};
export async function publishSimulated(task:NativeTask,p:LabPurchase,reading:NativeReading,clock:number,save:(v:LabPublication)=>Promise<boolean>){
 if(!Number.isSafeInteger(clock)||clock<0||!Number.isSafeInteger(p.deadline)||p.deadline<=clock||p.authorized!==true||p.rights!==true||p.policyConfirmed!==true||p.store!==task.store||p.gtin!==task.gtin)return 'blocked';
 const port:NativePort={dispatch:async()=>true,cancelUnsent:async()=>true,readOnce:async()=>reading,settle:async()=>true};
 const outcome=await runNativeTask(task,port);
 const price=reading.offer?.price;
 if(outcome.status!=='settled'||outcome.qualification!=='candidate_only'||typeof price!=='number')return 'rejected';
 const cents=Math.round(price*100);
 if(!Number.isSafeInteger(cents)||cents<=0||Math.abs(price*100-cents)>1e-6)return 'rejected';
 try{return await save({task:task.id,purchase:p.id,context:p.context,gtin:p.gtin,store:p.store,priceCents:cents,observedAt:new Date(clock).toISOString(),qualified:true,settled:true})===true?'persisted':'refused';}catch{return 'uncertain';}
}

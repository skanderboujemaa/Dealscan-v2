import { runNativeTask, type NativePort, type NativeTask, type NativeReading } from './pe23-worker';
import { assessOnlineDrop, type OnlineDropInput } from './refund-opportunity';
import type { PolicyData } from './policy-schema';
/** Laboratory projection only: no publication, persistence, push or Wallet writes. */
export async function previewCollection(task: NativeTask, port: NativePort, policy: PolicyData|null, purchase: Omit<OnlineDropInput,'price'|'localized'|'same_merchant'> & {store:string;merchant:string}, authorization: {active:boolean;rightsConfirmed:boolean}) {
  if (authorization.active !== true || authorization.rightsConfirmed !== true || purchase.store !== task.store || purchase.merchant !== 'walmart.ca') return {status:'blocked' as const, amount:0};
  const observed = {reading:null as NativeReading|null};
  const result = await runNativeTask(task,{dispatch:t=>port.dispatch(t),cancelUnsent:t=>port.cancelUnsent(t),settle:(t,c,k)=>port.settle(t,c,k),readOnce:async t=>{const r=await port.readOnce(t); observed.reading=r; return r;}});
  const price=observed.reading?.offer?.price;
  if(result.status!=='settled'||result.qualification!=='candidate_only'||typeof price!=='number') return {status:result.status,amount:0};
  const opportunity=assessOnlineDrop(policy,{...purchase,price,localized:true,same_merchant:true});
  return {status:opportunity.open?'to_confirm_in_store' as const:'no_opportunity' as const,amount:opportunity.amount};
}

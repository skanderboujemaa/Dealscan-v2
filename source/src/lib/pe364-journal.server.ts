import {runShadowPass,type Facts,type JournalPort} from './pe364-unified';
export type ShadowRpc=(name:string,args:Record<string,unknown>)=>Promise<{data:unknown;error:unknown}>;
/** Server-only adapter. Facts source remains an explicit integration requirement. No automatic scheduler. */
export async function runPersistedShadow(rpc:ShadowRpc,loadFacts:(id:string)=>Promise<Facts>,limit=100){
 const call=async(name:string,args:Record<string,unknown>)=>{const r=await rpc(name,args);if(r.error)throw Error('shadow RPC failed');return r.data;};
 const port:JournalPort={batch:async n=>{const rows=await call('pe364_batch',{p_limit:n});if(!Array.isArray(rows))throw Error('invalid batch');return rows;},facts:loadFacts,save:async(id,rev,d,due)=>(await call('pe364_save',{p_id:id,p_revision:rev,p_decision:d,p_due:due}))===true};
 return runShadowPass(port,limit);
}

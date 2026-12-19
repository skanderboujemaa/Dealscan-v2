import { paidPriceCollectionBlocked } from './monitoring-safety';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/integrations/supabase/types';
import type { PilotProfile } from './bluecart.server';
import { refreshWindowStart, type OfferProvider } from './search-provider';
import { runNativeTask, type NativeTask } from './pe23-worker';
type Admin = SupabaseClient<Database>;
type Env = Record<string,string|undefined>;
type Budget = { status:string; concurrency:number; credits:number|null; postal:Record<string,string>; checkedAt:string|null };
type Settings = { enabled?:boolean; last_cycle?:string; last_planned_at?:string; last_plan?:Record<string,unknown> };
// Narrow RPC bridge pending regeneration of Supabase types from the real DEV schema.
async function rpc<T>(admin:Admin,name:string,args:Record<string,unknown> = {}):Promise<T> {
  const { data,error } = await (admin as unknown as { rpc(n:string,a:Record<string,unknown>):Promise<{data:unknown;error:unknown}> }).rpc(name,args);
  if (error) throw new Error(`PE23 RPC failed: ${name}`);
  return data as T;
}
const planEnabled = (env:Env) => !paidPriceCollectionBlocked(env) && env["DEALSCAN_PE23_PLAN_ENABLED"] === '1';
// HARD transport hold: activation is a distinct reviewed change, never a side-effect of migration or flags.
const transportApproved = ():boolean => false;
async function budgetsOf(admin:Admin,profiles:PilotProfile[]) {
  const {data,error}=await admin.from('engine_controls').select('engine_key,status,details').in('engine_key',profiles.map(p=>p.budgetKey));
  if(error) throw error;
  return new Map(profiles.map(p=>{const row=data?.find(r=>r.engine_key===p.budgetKey); const d=(row?.details??{}) as {concurrency?:number; balance?:{credits?:number;checked_at?:string};postal_codes?:Record<string,string>};
    return [p.key,{status:row?.status??'missing',concurrency:Math.max(1,Number(d.concurrency)||1),credits:typeof d.balance?.credits==='number'&&Number.isFinite(d.balance.credits)?d.balance.credits:null,postal:d.postal_codes??{},checkedAt:d.balance?.checked_at??null} satisfies Budget] as const;}));
}
export async function collectionSettings(admin:Admin,profiles:PilotProfile[]) {
  const [{data,error},budgets]=await Promise.all([admin.from('engine_controls').select('status,details').eq('engine_key','price_collection').maybeSingle(),budgetsOf(admin,profiles)]);
  if(error) throw error;
  const details=(data?.details??{}) as Settings;
  return {enabled:data?.status==='active'&&details.enabled===true,details,slots:Math.max(1,...[...budgets.values()].map(b=>b.concurrency)),budgets};
}
export async function planDailyCollections(admin:Admin,profiles:PilotProfile[],now=new Date(),dryRun=false) {
  const cycle=refreshWindowStart(now).toISOString().slice(0,10);
  if(dryRun) return rpc<{status:'dry_run';contexts:number;pending:number;new_links:number}>(admin,'pe23_plan',{p_cycle:cycle,p_dry_run:true});
  if(!planEnabled(process.env)) return {status:'disabled' as const,pending:0};
  const settings=await collectionSettings(admin,profiles);
  if(!settings.enabled) return {status:'disabled' as const,pending:0};
  return rpc<{status:'planned';contexts:number;pending:number;new_links:number}>(admin,'pe23_plan',{p_cycle:cycle,p_dry_run:false});
}
export async function runCollectionPass(admin:Admin,env:Env,profiles:PilotProfile[],worker:string,deps:{providers?:Record<string,OfferProvider>;budgetMs?:number;now?:Date}={}) {
  const counters={done:0,retried:0,failed:0,credits:0,uncertain:0,candidates:0,stop:'empty' as const};
  if(!transportApproved()||!planEnabled(env)||env["DEALSCAN_PE23_COLLECTION_ENABLED"]!=='1') return counters;
  const settings=await collectionSettings(admin,profiles); if(!settings.enabled) return counters;
  const cycle=refreshWindowStart(deps.now??new Date()).toISOString().slice(0,10);
  const deadline=Date.now()+Math.min(deps.budgetMs??120000,120000);
  for(const profile of profiles){
    if(Date.now()>=deadline) break;
    const budget=settings.budgets.get(profile.key);
    if(budget?.status!=='active'||!env[profile.envKey]) continue;
    const provider=deps.providers?.[profile.key]??profile.provider(env);
    if(provider.key!==profile.key||provider.merchantDomain!=='walmart.ca') continue;
    // Refresh before 30-min expiry; SQL refuses a snapshot crossing another request or unresolved charge.
    if(provider.balance&&!(Date.now()-Date.parse(budget.checkedAt??'')<25*60000)){
      const started=new Date().toISOString();
      const credits=await provider.balance().catch(()=>null);
      if(credits!==null&&Number.isFinite(credits)&&credits>=0) await rpc<boolean>(admin,'pe23_balance_snapshot',{p_provider:profile.key,p_started:started,p_credits:credits});
    }
    // One reservation at a time, no hidden retries, no writes directly to the queue.
    const tasks=await rpc<NativeTask[]>(admin,'claim_price_collection_tasks',{p_worker:worker,p_provider:profile.key,p_budget_key:profile.budgetKey,p_cycle:cycle,p_limit:1,p_lease_seconds:150});
    for(const t of tasks??[]){
      const outcome=await runNativeTask(t,{
        dispatch:async task=>{
          if(!task.store||profile.localized&&!budget.postal[task.store]) return false;
          return rpc<boolean>(admin,'pe22_dispatch',{p_task:task.id,p_worker:worker,p_attempt:task.attempts});
        },
        cancelUnsent:task=>rpc<boolean>(admin,'pe23_cancel_unsent',{p_task:task.id,p_worker:worker,p_attempt:task.attempts}),
        readOnce:async task=>{
          const r=await provider.getProduct(task.item_id,{storeId:task.store,postalCode:task.store?budget.postal[task.store]??null:null});
          return {billingKnown:r.raw["billing_credits_known"]===true,credits:r.credits,offer:r.offer};
        },
        settle:(task,credits,known)=>rpc<boolean>(admin,'pe22_settle',{p_task:task.id,p_worker:worker,p_attempt:task.attempts,p_charged:credits,p_known:known}),
      });
      if(outcome.status==='settled'){counters.done++;counters.credits+=outcome.credits??0;if(outcome.qualification==='candidate_only') counters.candidates++;}
      else if(outcome.status==='uncertain') counters.uncertain++;
      else counters.failed++;
      // No recordPriceRefresh, Price Library or Wallet writes: candidate only; publication needs separate approval.
    }
  }
  return counters;
}

/** Pure, indicative admission plan. Not a transactional reservation or billing ledger.
 * Money is in integer CAD micros; provider credits are separate units.
 * Existing commitments must include pending/uncertain charges, supplied by trusted server. */
export type BudgetProvider = { id: string; creditsRemaining: bigint; microsPerCredit: bigint };
export type BudgetRequest = { key: string; deadline: number; options: readonly { provider: string; credits: bigint }[] };
export type BudgetPlan = { accepted: {key:string;provider:string;credits:bigint;micros:bigint}[]; deferred: {key:string;reason:'no_affordable_provider'}[]; projectedMicros:bigint; remainingMicros:bigint };
const validId = (s:string) => typeof s==='string' && s.trim()===s && s.length>0;
const nat=(n:bigint)=>typeof n==='bigint'&&n>=0n;
const cmp=(a:string,b:string)=>a<b?-1:a>b?1:0;
export function planBudget(requests:readonly BudgetRequest[], providers:readonly BudgetProvider[], capMicros:bigint, committedMicros:bigint):BudgetPlan {
 if(!nat(capMicros)||!nat(committedMicros)||committedMicros>capMicros) throw new Error('invalid or exceeded global budget');
 const available=new Map<string,{credits:bigint;rate:bigint}>();
 for(const p of providers){if(!validId(p.id)||available.has(p.id)||!nat(p.creditsRemaining)||!nat(p.microsPerCredit))throw new Error('invalid provider'); available.set(p.id,{credits:p.creditsRemaining,rate:p.microsPerCredit});}
 const seen=new Set<string>();
 for(const r of requests){if(!validId(r.key)||seen.has(r.key)||!Number.isSafeInteger(r.deadline)||r.deadline<0)throw new Error('invalid or duplicate request'); seen.add(r.key);const ids=new Set<string>();for(const o of r.options){if(!validId(o.provider)||ids.has(o.provider)||!nat(o.credits)||o.credits===0n)throw new Error('invalid or duplicate option');ids.add(o.provider);}}
 const accepted:BudgetPlan['accepted']=[],deferred:BudgetPlan['deferred']=[]; let remaining=capMicros-committedMicros;
 for(const r of [...requests].sort((a,b)=>a.deadline-b.deadline||cmp(a.key,b.key))){
  const candidates=r.options.flatMap(o=>{const p=available.get(o.provider);if(!p||o.credits>p.credits)return [];const micros=o.credits*p.rate;return micros<=remaining?[{...o,micros,p}]:[];}).sort((a,b)=>a.micros<b.micros?-1:a.micros>b.micros?1:cmp(a.provider,b.provider));
  const best=candidates[0]; if(!best){deferred.push({key:r.key,reason:'no_affordable_provider'});continue;}
  best.p.credits-=best.credits;remaining-=best.micros;accepted.push({key:r.key,provider:best.provider,credits:best.credits,micros:best.micros});
 }
 return {accepted,deferred,projectedMicros:capMicros-committedMicros-remaining,remainingMicros:remaining};
}

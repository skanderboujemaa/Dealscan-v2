export type PlanRow = {watch_id:string; context_id:string; deadline:string};
export type PreviewRow = PlanRow & {user_id:string; status:string; purchase_date:string; paid_unit_price:string; quantity:string; [key:string]:unknown};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
export function day(v:unknown):v is string {if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return false; const d=new Date(v+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===v;}
// Exact decimal text; no binary floating point or silent rounding.
export function positiveDecimal(v:unknown,scale:number):boolean {return typeof v==='string'&&/^\d+(\.\d+)?$/.test(v)&&v.length<=40&&/[1-9]/.test(v)&&((v.split('.')[1]??'').replace(/0+$/,'').length<=scale);}
export function inspect(owner:string,plan:readonly PlanRow[],rows:readonly PreviewRow[],today:string,complete:boolean){
 if(!uuid(owner)||!day(today)||complete!==true)throw Error('invalid snapshot');
 const authorized=new Map<string,PlanRow>();
 for(const p of plan){if(!uuid(p.watch_id)||!uuid(p.context_id)||!day(p.deadline)||authorized.has(p.watch_id))throw Error('invalid plan');authorized.set(p.watch_id,p);}
 const seen=new Set<string>();
 return rows.map(r=>{if(r.user_id!==owner||!uuid(r.watch_id)||seen.has(r.watch_id))throw Error('foreign or duplicate watch');seen.add(r.watch_id);
 const gaps:string[]=[];const p=authorized.get(r.watch_id);
 if(!p||p.context_id!==r.context_id||p.deadline!==r.deadline)gaps.push('authorization_missing_or_changed');
 if(!['not_monitored','watching'].includes(r.status))gaps.push('status_not_admissible');
 if(!day(r.deadline)||!day(r.purchase_date)||r.purchase_date>today||r.deadline<r.purchase_date)gaps.push('invalid_dates');else if(r.deadline<today)gaps.push('expired');
 for(const k of ['context_id','receipt_id','receipt_item_id','product_id','merchant_id'])if(!uuid(r[k]))gaps.push('invalid_'+k);
 for(const k of ['country','currency','zone_key','channel','seller','context_key','official_domain']){const v=r[k];if(typeof v!=='string'||!v.trim()||v.trim().toLowerCase()==='unknown')gaps.push('missing_'+k);}
 // Empty is the canonical legacy representation, not evidence of absence of variants.
 const variant=r['variant_key'];
 if(variant===''){
   const parts=['merchant_id','product_id','variant_key','country','currency','seller','zone_key','channel'].map(k=>r[k]);
   if(!parts.every(v=>typeof v==='string'&&!v.includes('|'))||parts.join('|')!==r['context_key'])gaps.push('unverified_empty_variant_context');
 }else if(typeof variant!=='string'||!variant.trim()||variant!==variant.trim()||variant.toLowerCase()==='unknown'||variant.includes('|'))gaps.push('missing_variant_key');
 if(r['country']!=='CA'||r['currency']!=='CAD')gaps.push('unsupported_market');
 if(!positiveDecimal(r.paid_unit_price,6))gaps.push('unsupported_paid_unit_price');
 if(!positiveDecimal(r.quantity,6))gaps.push('unsupported_quantity');
 return {watch_id:r.watch_id,admitted:gaps.length===0,cap_microcad:gaps.length===0?5000:0,quota_debit:0,dispatch_allowed:false,gaps:[...gaps,...(variant===''?['variant_identity_unverified']:[]),'supplier_mapping_unverified','refund_baseline_unverified','policy_version_unverified','commercial_rights_unverified']};});
}

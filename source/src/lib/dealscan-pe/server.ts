import {inspect,day,type PlanRow,type PreviewRow} from './admission';
type Rpc=(name:'dealscan_pe_admission_snapshot'|'revoke_monitoring_pilot',args:Record<string,string>)=>Promise<{data:unknown;error:unknown}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const record=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
export function serverBridge(rpc:Rpc,sessionUser:unknown,enabled:string|undefined,pilotUser:string|undefined){
 if(!uuid(sessionUser)||enabled!=='1'||pilotUser!==sessionUser)throw Error('Pilote indisponible');
 const owner=sessionUser;
 return {
 async admission(){
 const {data,error}=await rpc('dealscan_pe_admission_snapshot',{p_user_id:owner});
 if(error||!record(data)||data['dispatch_allowed']!==false||data['complete']!==true||!day(data['today'])||!Array.isArray(data['plan'])||!Array.isArray(data['rows']))throw Error('Instantané indisponible');
 const plan:PlanRow[]=data['plan'].map((p:unknown)=>{if(!record(p)||!uuid(p['watch_id'])||!uuid(p['context_id'])||!day(p['deadline']))throw Error('Plan invalide');return {watch_id:p['watch_id'],context_id:p['context_id'],deadline:p['deadline']};});
 const rows:PreviewRow[]=data['rows'].map((r:unknown)=>{if(!record(r)||!uuid(r['watch_id'])||!uuid(r['context_id'])||!day(r['deadline'])||r['user_id']!==owner||typeof r['status']!=='string'||typeof r['purchase_date']!=='string'||typeof r['paid_unit_price']!=='string'||typeof r['quantity']!=='string')throw Error('Ligne invalide');return {...r,watch_id:r['watch_id'],context_id:r['context_id'],deadline:r['deadline'],user_id:owner,status:r['status'],purchase_date:r['purchase_date'],paid_unit_price:r['paid_unit_price'],quantity:r['quantity']};});
 const ids=new Set(plan.map(p=>p.watch_id));
 if(plan.length!==rows.length||rows.some(r=>!ids.has(r.watch_id)))throw Error('Instantané incomplet');
 return {today:data['today'],results:inspect(owner,plan,rows,data['today'],true),dispatch_allowed:false as const};
 },
 async revoke(input:unknown){
 if(!record(input)||Object.keys(input).length!==1||!uuid(input['watchId']))throw Error('Sélection invalide');
 const {data,error}=await rpc('revoke_monitoring_pilot',{p_user_id:owner,p_watch_id:input['watchId']});
 if(error||!record(data)||data['status']!=='revoked'||data['quota_debit']!==0||data['dispatch_allowed']!==false||typeof data['revoked_at']!=='string'||!Number.isFinite(Date.parse(data['revoked_at'])))throw Error('Révocation non confirmée');
 return {status:'revoked' as const,revoked_at:data['revoked_at'],quota_debit:0 as const,dispatch_allowed:false as const};
 }
 };
}

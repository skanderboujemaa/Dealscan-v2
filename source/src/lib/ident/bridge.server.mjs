import { identifyBlueCart } from './bluecart-identification.server.mjs';
// INTERNAL only. rpc must be an owner-authorized restricted bridge, NOT a browser client.
// No role grants are included. The caller must load and authorize the binding from DB.
export async function runBoundIdentification({rpc, binding, apiKey, transport, enabled=false}) {
  let attempt=null;
  const gate={
    reserve:async b=>{
      const rows=await rpc('ds_ident_reserve_bound',{p_grant:b.grantId,p_user:b.userId,p_gtin:b.gtin,p_operation:b.operation,p_item:b.itemId,p_store:b.storeId});
      const row=Array.isArray(rows)&&rows.length===1?rows[0]:null;
      if(!row||typeof row.id!=='string'||!Number.isSafeInteger(row.max_credits)||row.max_credits<=0)return null;
      attempt=row.id;return {id:row.id,maxCredits:row.max_credits};
    },
    settle:async s=>rpc('ds_ident_settle_quota',{p_attempt:s.id,p_credits:s.uncertain?null:s.credits,p_uncertain:s.uncertain})
  };
  const result=await identifyBlueCart({...binding,apiKey,transport,enabled,gate});
  if(['candidates','identity_candidate'].includes(result.status)) {
    if(!attempt||await rpc('ds_ident_save_result',{p_attempt:attempt,p_result:result})!==true)return {status:'proof_not_saved'};
  }
  // Réponse refusée : la preuve du refus (motifs, identifiants renvoyés) est conservée avec la tentative.
  else if(result.rejection&&attempt) return {...result,proofSaved:await rpc('ds_ident_save_result',{p_attempt:attempt,p_result:result})===true};
  return result;
}

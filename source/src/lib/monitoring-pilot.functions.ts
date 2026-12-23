import { createServerFn } from '@tanstack/react-start';
import { legacyOnly } from '@/lib/legacy-freeze';
import { z } from 'zod';
import { requireSupabaseAuth } from '@/integrations/supabase/auth-middleware';
import { disabledPilot, type PilotState } from './monitoring-pilot';
const enabledFor = (userId: string) => process.env["DEALSCAN_MONITORING_PREVIEW"] === "1" && process.env["DEALSCAN_MONITORING_PREVIEW_USER"] === userId;
const stateSchema = z.object({remaining:z.number().int().nonnegative().nullable(),granted:z.number().int().nonnegative().nullable(),candidates:z.array(z.object({itemId:z.string().uuid(),watchId:z.string().uuid(),selectable:z.boolean(),reserved:z.boolean(),authorized:z.boolean()}))});
export const getMonitoringPilot = createServerFn({method:'GET'}).middleware([legacyOnly, requireSupabaseAuth])
 .validator((d)=>z.object({receiptId:z.string().uuid()}).parse(d))
 .handler(async ({data,context}):Promise<PilotState>=>{
   if(!enabledFor(context.userId)) return disabledPilot();
   const {supabaseAdmin}=await import('@/integrations/supabase/client.server');
   const {data:state,error}=await supabaseAdmin.rpc('monitoring_pilot_state',{p_user_id:context.userId,p_receipt_id:data.receiptId});
   if(error) throw new Error('Pilote indisponible.');
   return {enabled:true,...stateSchema.parse(state)};
 });
export const selectMonitoringPilot = createServerFn({method:'POST'}).middleware([legacyOnly, requireSupabaseAuth])
 .validator((d)=>z.object({watchId:z.string().uuid()}).parse(d))
 .handler(async ({data,context})=>{
   if(!enabledFor(context.userId)) throw new Error('Pilote indisponible.');
   const {supabaseAdmin}=await import('@/integrations/supabase/client.server');
   const {data:result,error}=await supabaseAdmin.rpc('authorize_monitoring_pilot',{p_user_id:context.userId,p_watch_id:data.watchId});
   if(error) throw new Error('Sélection non confirmée. Actualisez le solde.');
   // Premier relevé programmé cinq minutes après l'activation (réveil unique partagé) ; sans autorisation fournisseur ouverte, rien n'est programmé.
   await (supabaseAdmin as unknown as {rpc(n:string,a:Record<string,unknown>):Promise<{error:unknown}>}).rpc('schedule_collection_wake',{p_delay_seconds:300}).then(()=>undefined,()=>undefined);
   return z.object({reserved:z.number().int().nonnegative(),remaining:z.number().int().nonnegative(),status:z.literal('authorized_not_collected')}).parse(result);
 });

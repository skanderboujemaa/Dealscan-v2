import { createFileRoute } from "@tanstack/react-router";
import { legacyFrozenResponse } from "@/lib/legacy-freeze";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import { planDailyCollections } from "@/lib/price-collection.server";
import { recordCollectionRun, runPriceCollection } from "@/lib/ident/online-collection.server";
import { collectionContinues } from "@/lib/online-price";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/api/public/jobs/launch-pilot")({
  server: { handlers: { POST: async ({ request }) => {
    const frozen = legacyFrozenResponse(); if (frozen) return frozen; // V1 : ancien moteur gelé
    if (process.env["DEALSCAN_MONITORING_PREVIEW"] !== "1") return new Response("Isolated DEV required", {status:503});
    const tick = process.env["DEALSCAN_LAUNCH_PILOT_TICK"] === "1";
    const preview = process.env["DEALSCAN_LAUNCH_PLAN_PREVIEW"] === "1";
    const collection = process.env["DEALSCAN_DEV_WALMART_COLLECTION"] === "1";
    if (!tick && !preview && !collection) return new Response("Pilot disabled", {status:503});
    const body = (await request.clone().json().catch(() => null)) as { token?: unknown; task?: unknown; relay?: unknown } | null;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Relais du relevé programmé : la base rappelle cette route avec un jeton à usage unique (wake_launch_collection), valable 10 minutes.
    const token = collection && body?.task === "launch_collection" && typeof body.token === "string" && UUID.test(body.token) ? body.token : null;
    if (token) {
      const { data: used } = await supabaseAdmin.from("job_wakeups").delete().eq("token", token).gte("created_at", new Date(Date.now() - 600_000).toISOString()).select("token");
      if (!used?.length) return new Response("Unauthorized", {status:401});
    } else {
      const authFailure = await authenticateCronRequest(request);
      if (authFailure) return authFailure;
    }
    try {
      if (collection) {
        if (tick || preview) return new Response("Pilot flags conflict", {status:503});
        const apiKey = process.env["BLUECART_API_KEY"];
        if (!apiKey) return new Response("Pilot unavailable", {status:503});
        const rpc = async (name:string,args:Record<string,unknown>) => {
          const {data,error}=await (supabaseAdmin as unknown as {rpc(n:string,a:Record<string,unknown>):Promise<{data:unknown;error:unknown}>}).rpc(name,args);
          if(error) throw new Error("Collection RPC unavailable");
          return data;
        };
        // Appel programmé : il répond tout de suite (le déclencheur coupe après 5 s) et confie le relevé au relais de la base.
        if (!token && body?.relay === true) return Response.json({status:"relayed",woken:await rpc("wake_launch_collection",{p_origin:new URL(request.url).origin})});
        // Cycle : les surveillances arrivées à échéance sont choisies par la base, une par relevé. Une erreur sur un produit n'arrête pas
        // les suivants ; trois relevés au plus par invocation, puis le relais reprend la suite (délais du fournisseur).
        const origin=new URL(request.url).origin, begun=Date.now(), results:Record<string,unknown>[]=[];
        let more=false;
        for (let i=0;i<3;i++) {
          let result:{status:string}&Record<string,unknown>;
          try {
            result=await runPriceCollection({apiKey,worker:crypto.randomUUID(),transport:fetch,gate:{
              prepare:x=>rpc("ds_walmart_prepare",{p_worker:x.worker,p_started:x.started,p_remaining:x.remaining}),
              settle:x=>rpc("pe22_settle",{p_task:x.taskId,p_worker:x.worker,p_attempt:x.attempt,p_charged:x.credits,p_known:x.known}),
              publish:x=>rpc("ds_walmart_publish",{p_task:x.taskId,p_attempt:x.attempt,p_context:x.contextId,p_proof:x.proof}),
              reading:x=>rpc("ds_match_reading",{p_task:x.taskId,p_attempt:x.attempt,p_confirmed:x.confirmed,p_reasons:x.reasons}),
            }});
          } catch { result={status:"run_failed"}; }
          await recordCollectionRun(supabaseAdmin,result).catch(() => undefined);
          // Identité devenue incertaine : la requalification repart d'elle-même (inerte sans enveloppe ouverte), sans attendre un nouveau ticket.
          if ((result as {match?:unknown}).match==="requalify") await rpc("wake_ident",{}).catch(() => null);
          const {identity,...shown}=result as typeof result & {identity?:unknown};
          results.push({...shown,identityConfirmed:!!identity});
          if (!collectionContinues(result.status)) break;
          if (i===2 || Date.now()-begun>45_000) more=true;
          if (more) break;
        }
        const cycle=await rpc("collection_cycle_status",{}).catch(() => null);
        if (cycle) await supabaseAdmin.from("engine_controls").update({details:{...(((await supabaseAdmin.from("engine_controls").select("details").eq("engine_key","launch_collection").maybeSingle()).data?.details ?? {}) as Record<string,unknown>),last_cycle:cycle} as never}).eq("engine_key","launch_collection");
        const relayed=more ? await rpc("wake_launch_collection",{p_origin:origin}).catch(() => 0) : 0;
        return Response.json({status:"cycle",results,cycle,relayed});
      }
      if (tick) {
        const {data,error} = await (supabaseAdmin as unknown as {rpc(n:string,a:Record<string,unknown>):Promise<{data:unknown;error:unknown}>}).rpc("launch_pilot_tick", {});
        if (error) return new Response("Pilot tick unavailable", {status:503});
        return Response.json({status:"pilot_tick",result:data,transport:"disabled"});
      }
      const plan = await planDailyCollections(supabaseAdmin, [], new Date(), true);
      return Response.json({status:"preview_dry_run",plan,transport:"disabled"});
    } catch { return new Response("Pilot unavailable", {status:503}); }
  } } }
});

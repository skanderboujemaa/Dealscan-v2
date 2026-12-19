import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { identifyReceiptProducts } from "./product-identity.server";
import { createIdentityClient } from "./identity-client.server";
type Admin = SupabaseClient<Database>;
type Job = { id: string; receipt_id: string; analysis_id: string; reference: string; lease_token: string; execution_mode: "serial" | "parallel_local" };
function rpcFor(admin: Admin) {
  const raw = admin as unknown as { rpc(n: string, a: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
  return async (n: string, a: Record<string, unknown> = {}) => {
    const r = await raw.rpc(n, a);
    if (r.error) throw new Error(n);
    return r.data;
  };
}
export async function runIdentityQueue(admin: Admin, token: string, isolated: boolean, openLookups: boolean) {
  const rpc = rpcFor(admin);
  if (await rpc("ds_identity_consume_wake", { p_token: token }) !== true) return new Response("Unauthorized", { status: 401 });
  try {
    const job = await rpc("ds_x1_identity_claim") as Job | null;
    if (!job) return Response.json({ status: "idle" });
    try {
      if (job.execution_mode !== "serial" && job.execution_mode !== "parallel_local") throw new Error("unknown_identity_mode");
      const parallel = job.execution_mode === "parallel_local";
      const scoped = createIdentityClient(job.id, job.lease_token);
      if (await rpcFor(scoped)("ds_x1_identity_check_request", { p_id: job.id, p_token: job.lease_token }) !== true) throw new Error("identity_fence_unavailable");
      const result = await identifyReceiptProducts(scoped, job.receipt_id, fetch, {
        localOnly: isolated || parallel, openLookups: !parallel && openLookups,
        reference: job.reference, analysisId: job.analysis_id, queueFenced: true, deferLearning: parallel,
      });
      if (!result.metrics.lines) throw new Error("reference_missing");
      if (await rpc("ds_identity_finish", { p_id: job.id, p_token: job.lease_token, p_ok: true }) !== true) return Response.json({ status: "lease_lost" });
      // Never initiate paid-provider work from the experimental local parallel path or isolated preview.
      if (!parallel && !isolated) await rpc("wake_ident").catch(() => null);
      return Response.json({ status: "done" });
    } catch {
      const accepted = await rpc("ds_identity_finish", { p_id: job.id, p_token: job.lease_token, p_ok: false, p_error: "identity_worker_failed" }).catch(() => false);
      return Response.json({ status: accepted === true ? "retry_or_dead" : "lease_lost_or_unavailable" });
    }
  } finally {
    // Failure and idle paths also release the pipeline; the authenticated cron is the backup.
    await rpc("ds_identity_wake").catch(() => null);
  }
}

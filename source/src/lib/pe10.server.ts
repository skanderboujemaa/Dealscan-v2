// PE-10.5 server wiring: session-scoped reads through the installed PostgreSQL functions only.
// Planning is a simulation: nothing here dispatches, collects, debits quota or touches Wallet.
import { serverBridge } from "./dealscan-pe/server";
import { schedule } from "./dealscan-pe/scheduler";
import type { PlanRow, PreviewRow } from "./dealscan-pe/admission";

export type PeRpc = Parameters<typeof serverBridge>[0];

export function pePilot(rpc: PeRpc, sessionUser: string, enabled: string | undefined, pilotUser: string | undefined) {
  let snapshot: unknown = null;
  const bridge = serverBridge(
    async (name, args) => {
      const result = await rpc(name, args);
      if (name === "dealscan_pe_admission_snapshot") snapshot = result.data;
      return result;
    },
    sessionUser,
    enabled,
    pilotUser,
  );
  return {
    admission: () => bridge.admission(),
    revoke: (input: unknown) => bridge.revoke(input),
    async simulatedPlan() {
      // bridge.admission() validates the snapshot shape and ownership before it is reused here.
      const admission = await bridge.admission();
      const { plan, rows } = snapshot as { plan: PlanRow[]; rows: PreviewRow[] };
      const gaps = new Map(admission.results.map((r) => [r.watch_id, r.gaps]));
      const batches = schedule(sessionUser, plan, rows, admission.today, true);
      return {
        simulation: true as const,
        dispatch_allowed: false as const,
        today: admission.today,
        authorized: plan.length,
        admitted: admission.results.filter((r) => r.admitted).length,
        batches: batches.length,
        jobs: batches.flat().map((job) => ({
          day: job.day,
          contextId: job.context,
          watchIds: job.watchIds,
          deadline: job.deadline,
          dispatch_allowed: false as const,
          // Unverified commercial identity, supplier mapping or rights keep collection closed.
          blockedBy: [...new Set(job.watchIds.flatMap((id) => gaps.get(id) ?? []))],
        })),
      };
    },
  };
}

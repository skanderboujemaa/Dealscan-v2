import { createFileRoute } from "@tanstack/react-router";
import { dataModel } from "@/lib/v1/app-mode";
import { checkSchedulerRequest, runDailyTask } from "@/lib/v1/scheduler-v1.server";
import type { V1Db } from "@/lib/v1/receipts-v1.server";

// Tâche quotidienne V1, appelable par un planificateur (POST, « Authorization: Bearer <secret> »).
// DÉSACTIVÉE par défaut (DEALSCAN_SCHEDULER_ENABLED=false) ; secret lu dans .env.local ; simulation locale seulement.
// Aucun planificateur n'est branché : voir docs/SCHEDULER.md.
export const Route = createFileRoute("/api/v1/scheduler/daily")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (dataModel(process.env) !== "v1") return new Response("Not found", { status: 404 });
        const auth = checkSchedulerRequest(process.env, request.headers.get("authorization"));
        if (auth === "disabled") return new Response("Scheduler disabled", { status: 503 });
        if (auth === "secret_missing")
          return new Response("Scheduler secret missing", { status: 503 });
        if (auth !== "ok") return new Response("Unauthorized", { status: 401 });
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const result = await runDailyTask(
          supabaseAdmin as unknown as V1Db,
          process.env,
          "scheduler",
        );
        if (result.status === "simulation_disabled")
          return new Response("Simulation only", { status: 503 });
        if (result.status === "already_running") return Response.json(result, { status: 409 });
        return Response.json(result, { status: result.status === "succeeded" ? 200 : 500 });
      },
    },
  },
});

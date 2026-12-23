import { createServerFn } from "@tanstack/react-start";
import { legacyOnly } from "@/lib/legacy-freeze";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { pePilot } from "./pe10.server";

async function pilot(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return pePilot(
    async (name, args) => {
      if (name === "dealscan_pe_admission_snapshot") return await supabaseAdmin.rpc(name, { p_user_id: args["p_user_id"]! });
      return await supabaseAdmin.rpc(name, { p_user_id: args["p_user_id"]!, p_watch_id: args["p_watch_id"]! });
    },
    userId,
    process.env["DEALSCAN_MONITORING_PREVIEW"],
    process.env["DEALSCAN_MONITORING_PREVIEW_USER"],
  );
}

export const getPeAdmission = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => (await pilot(context.userId)).admission());

export const getPeSimulatedPlan = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => (await pilot(context.userId)).simulatedPlan());

export const revokePeMonitoring = createServerFn({ method: "POST" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .validator((d) => z.object({ watchId: z.string().uuid() }).strict().parse(d))
  .handler(async ({ context, data }) => (await pilot(context.userId)).revoke(data));

import { createServerFn } from "@tanstack/react-start";
import { legacyOnly } from "@/lib/legacy-freeze";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Données économiques internes : administrateurs seulement, vérifié côté serveur ; jamais montrées aux utilisateurs. */
export const getCostDashboard = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: role } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", context.userId).eq("role", "admin").maybeSingle();
    if (!role) return { allowed: false as const };
    const { loadCostDashboard } = await import("./cost-engine.server");
    return { allowed: true as const, dashboard: await loadCostDashboard(supabaseAdmin) };
  });

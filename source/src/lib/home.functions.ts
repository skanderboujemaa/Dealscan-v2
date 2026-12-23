import { createServerFn } from "@tanstack/react-start";
import { legacyOnly } from "@/lib/legacy-freeze";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Home tab: the signed-in user's receipts, potential and monitoring, read server-side. Each section fails alone. */
export const getMyHome = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { walletFor } = await import("./refund-engine.server");
    const { watchSummariesFor } = await import("./watch-summaries.server");
    const { buildHome } = await import("./home");
    const [receipts, wallet, watches] = await Promise.allSettled([
      supabaseAdmin
        .from("receipts")
        .select("id, status, created_at, purchase_date, total_amount, currency, merchants(name)")
        .eq("user_id", context.userId)
        .order("created_at", { ascending: false })
        .limit(5000)
        .then(({ data, error }) => {
          if (error) throw error;
          return (data ?? []).map((r) => ({ ...r, merchant: (r.merchants as { name: string } | null)?.name ?? null }));
        }),
      walletFor(supabaseAdmin, context.userId),
      watchSummariesFor(supabaseAdmin, context.userId),
    ]);
    return buildHome({
      receipts: receipts.status === "fulfilled" ? receipts.value : null,
      wallet: wallet.status === "fulfilled" ? wallet.value : null,
      monitors: watches.status === "fulfilled" ? watches.value.monitors : null,
    });
  });

import { createServerFn } from "@tanstack/react-start";
import { legacyOnly } from "@/lib/legacy-freeze";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getMyWallet = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { walletFor } = await import("./refund-engine.server");
    return walletFor(supabaseAdmin, context.userId);
  });

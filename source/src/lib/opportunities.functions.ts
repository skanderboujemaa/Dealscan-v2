import { createServerFn } from "@tanstack/react-start";
import { legacyOnly } from "@/lib/legacy-freeze";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Notifications de l'utilisateur connecté, les plus récentes d'abord. */
export const getMyNotifications = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("notifications").select("id,kind,title,body,opportunity_id,receipt_id,read_at,created_at")
      .eq("user_id", context.userId).order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error("Lecture des notifications impossible");
    const items = (data ?? []).map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, opportunityId: n.opportunity_id, receiptId: n.receipt_id, read: n.read_at != null, createdAt: n.created_at }));
    return { items, unread: items.filter((n) => !n.read).length };
  });

export const markNotificationRead = createServerFn({ method: "POST" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .validator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("notifications").update({ read_at: new Date().toISOString() }).eq("id", data.id).eq("user_id", context.userId).is("read_at", null);
    return { status: "read" as const };
  });

export const getRefundOpportunity = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .validator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { opportunityFor } = await import("./refund-opportunity.server");
    return opportunityFor(supabaseAdmin, data.id, context.userId);
  });

/** Fiches ouvertes de l'utilisateur : liste seulement, aucun montant n'entre dans les compteurs du Wallet. */
export const getMyOpportunities = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("refund_opportunities").select("id,receipt_id,potential_amount,currency,claim_deadline,evidence")
      .eq("user_id", context.userId).eq("status", "to_confirm_in_store").order("detected_at", { ascending: false }).limit(100);
    if (error) throw new Error("Lecture des fiches impossible");
    return (data ?? []).map((o) => {
      const e = o.evidence as { title?: string | null; receipt_label?: string | null } | null;
      return { id: o.id, receiptId: o.receipt_id, amount: Number(o.potential_amount), currency: o.currency, claimDeadline: o.claim_deadline, title: e?.title ?? e?.receipt_label ?? "Produit" };
    });
  });

/** L'utilisateur confirme lui-même avoir été remboursé, avec le montant réellement reçu. */
export const declareRefundReceived = createServerFn({ method: "POST" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .validator((d) => z.object({ id: z.string().uuid(), amount: z.number().positive().max(100000) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { declareRefundReceived: declare } = await import("./refund-opportunity.server");
    return declare(supabaseAdmin, data.id, context.userId, data.amount);
  });

/** Historique des remboursements obtenus (déclarés reçus), les plus récents d'abord. */
export const getMyReceivedRefunds = createServerFn({ method: "GET" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.from("refund_opportunities").select("id,received_amount,received_at,currency,evidence")
      .eq("user_id", context.userId).eq("status", "refunded").order("received_at", { ascending: false }).limit(100);
    if (error) throw new Error("Lecture de l'historique impossible");
    return (data ?? []).map((o) => {
      const e = o.evidence as { title?: string | null; receipt_label?: string | null } | null;
      return { id: o.id, amount: Number(o.received_amount ?? 0), currency: o.currency, receivedAt: o.received_at, title: e?.title ?? e?.receipt_label ?? "Produit" };
    });
  });

/** L'utilisateur corrige le montant réellement reçu d'un remboursement déjà confirmé. */
export const correctRefundReceived = createServerFn({ method: "POST" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .validator((d) => z.object({ id: z.string().uuid(), amount: z.number().positive().max(100000) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { correctDeclaredRefund } = await import("./refund-opportunity.server");
    return correctDeclaredRefund(supabaseAdmin, data.id, context.userId, data.amount);
  });

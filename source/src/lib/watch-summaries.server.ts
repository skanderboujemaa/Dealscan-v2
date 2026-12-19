import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

type Admin = SupabaseClient<Database>;

/**
 * Per-receipt watch counts (Mes tickets) and the status of every watch (Accueil), computed
 * server-side by monitoringFor for one user. Read-only: never calls a provider.
 */
export async function watchSummariesFor(admin: Admin, userId: string) {
    const [{ data: items, error }, { data: watches, error: watchError }] = await Promise.all([
      admin.from("receipt_items").select("receipt_id, line_kind, total_price").eq("user_id", userId).in("line_kind", ["product", "fee"]).limit(5000),
      admin.from("price_watches").select("id, receipt_id, status, watch_until, paid_unit_price, product_aliases(gtin, receipt_code, status), receipt_items!price_watches_receipt_item_id_fkey!inner(line_kind)").neq("receipt_items.line_kind", "fee").eq("user_id", userId).neq("status", "not_monitored").limit(5000),
    ]);
    if (error || watchError) throw new Error("Lecture des surveillances impossible");
    const { monitoringFor } = await import("./watch-status.server");
    const { classifyReceiptCode } = await import("./product-identity");
    const { byWatch } = await monitoringFor(admin, (watches ?? []).map((w) => {
      const a = w.product_aliases as { gtin: string | null; receipt_code: string; status: string } | null;
      return { id: w.id, receiptId: w.receipt_id, status: w.status, watchUntil: w.watch_until, gtin: a ? a.gtin ?? classifyReceiptCode(a.receipt_code).gtinCandidates[0] ?? null : null,
        paid: Number.isFinite(Number(w.paid_unit_price)) ? Number(w.paid_unit_price) : null, identified: a?.status === "confirmed" };
    }));
    const receiptIds = [...new Set((items ?? []).map((i) => i.receipt_id))];
    const monitors = [...byWatch.values()].map((m) => ({ monitor: m.monitor, nextCheckAt: m.nextCheckAt }));
    const receipts = receiptIds.map((receiptId) => {
      const mine = (watches ?? []).filter((w) => w.receipt_id === receiptId).map((w) => byWatch.get(w.id)).filter((m) => !!m);
      const count = (...kinds: string[]) => mine.filter((m) => kinds.includes(m.monitor)).length;
      return { receiptId,
        products: (items ?? []).filter((i) => i.receipt_id === receiptId && i.line_kind === "product" && i.total_price != null).length,
        fees: (items ?? []).filter((i) => i.receipt_id === receiptId && i.line_kind === "fee").length,
        identified: mine.filter((m) => m.identified).length, watched: count("active", "drop"), identifying: count("identifying"),
        suspended: count("suspended_credits", "suspended_policy"), failed: count("refresh_failed"), unavailable: count("source_unavailable"), expired: count("expired") };
    });
    return { receipts, monitors };
}

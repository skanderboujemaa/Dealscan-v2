// Implémentation Supabase (service role) du port PriceReadingStore, sur le schéma db/v1 (0001 à 0003).
import type { SupabaseClient } from "@supabase/supabase-js";
import { policySchema } from "../policy-schema";
import type { PriceReadingStore, ReserveOutcome, WatchRow } from "./price-reading.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any>;

export function supabasePriceReadingStore(admin: Admin): PriceReadingStore {
  return {
    async reserve(provider, sku, estimateCents, day) {
      const { data, error } = await admin.rpc("v1_reserve_price_reading", {
        p_provider: provider,
        p_sku: sku,
        p_estimate_cents: estimateCents,
        p_day: day,
      });
      if (error || typeof data !== "string") throw new Error("price_reservation_failed");
      if (data.startsWith("reserved:")) return { status: "reserved", id: data.slice(9) };
      if (["disabled", "already_today", "product_limit", "budget_exhausted"].includes(data))
        return { status: data } as ReserveOutcome;
      throw new Error("price_reservation_invalid");
    },
    async settle(reservationId, reportedCents, reading) {
      const payload = reading && {
        merchant_id: reading.merchantId,
        price_cents: reading.priceCents,
        regular_price_cents: reading.regularPriceCents ?? "",
        currency: reading.currency,
        province: reading.province ?? "",
        sold_by_merchant: reading.soldByMerchant,
        available: reading.available,
        observed_at: reading.observedAt,
        source: reading.source,
      };
      const { data, error } = await admin.rpc("v1_settle_price_reading", {
        p_reservation: reservationId,
        p_reported_cents: reportedCents,
        p_reading: payload,
      });
      if (error || (data !== "read" && data !== "failed" && data !== "already_settled"))
        throw new Error("price_settlement_failed");
      return data;
    },
    async readingId(provider, sku, day) {
      const { data, error } = await admin
        .from("online_price_readings")
        .select("id")
        .eq("provider", provider)
        .eq("sku", sku)
        .eq("observed_on", day)
        .maybeSingle();
      if (error) throw new Error("price_reading_unreadable");
      return (data as { id: string } | null)?.id ?? null;
    },
    async activeWatches(merchantId, sku, day) {
      const { data, error } = await admin
        .from("watches")
        .select(
          "id,user_id,purchase_date,paid_unit_cents,quantity,receipt_items!inner(sku),policies(data),opportunities(status,potential_cents)",
        )
        .eq("merchant_id", merchantId)
        .eq("status", "active")
        .eq("receipt_items.sku", sku)
        .gte("deadline", day)
        .limit(500);
      if (error) throw new Error("watches_unreadable");
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return ((data ?? []) as any[]).map((w): WatchRow => {
        const policy = policySchema.safeParse(w.policies?.data);
        const opp = Array.isArray(w.opportunities) ? w.opportunities[0] : w.opportunities;
        return {
          watchId: w.id,
          userId: w.user_id,
          purchaseDate: w.purchase_date,
          paidUnitCents: w.paid_unit_cents,
          quantity: w.quantity == null ? null : Number(w.quantity),
          channel: "store",
          priorRefundsCents: null,
          policy: policy.success ? policy.data : null,
          opportunityStatus: opp?.status ?? null,
          opportunityPotentialCents: opp?.potential_cents ?? null,
        };
      });
    },
    async saveOpportunity(o) {
      const { data, error } = await admin
        .from("opportunities")
        .upsert(
          {
            watch_id: o.watchId,
            user_id: o.userId,
            online_reading_id: o.readingId,
            price_check_id: null,
            status: o.status,
            potential_cents: o.potentialCents,
            reasons: o.reasons,
            assessed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "watch_id" },
        )
        .select("id")
        .single();
      if (error || !data) throw new Error("opportunity_not_saved");
      const id = (data as { id: string }).id;
      // Notification : codes stables, l'app traduit. Une par relevé et par achat.
      const note = await admin.from("notifications").upsert(
        {
          user_id: o.userId,
          kind: "opportunity",
          opportunity_id: id,
          watch_id: o.watchId,
          params: { potentialCents: o.potentialCents, source: "online_price_observed" },
          dedupe_key: `opportunity:${o.watchId}:${o.readingId}`,
        },
        { onConflict: "dedupe_key", ignoreDuplicates: true },
      );
      if (note.error) throw new Error("notification_not_saved");
      return "saved";
    },
  };
}

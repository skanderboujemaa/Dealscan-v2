import { createServerFn } from "@tanstack/react-start";
import { legacyOnly } from "@/lib/legacy-freeze";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const exportMyData = createServerFn({ method: "POST" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const [profile, receipts, analyses, items] = await Promise.all([
      context.supabase.from("profiles").select("*").eq("id", context.userId).maybeSingle(),
      context.supabase.from("receipts").select("id, status, purchase_date, total_amount, currency, created_at, source").eq("user_id", context.userId),
      context.supabase.from("receipt_analyses").select("receipt_id, version, status, checkpoint, provider, model, raw_ocr_text, extracted, normalized, reconciliation, metrics, created_at").eq("user_id", context.userId),
      context.supabase.from("receipt_items").select("receipt_id, line_number, line_kind, raw_description, merchant_reference, upc, ean, sku, quantity, unit_price, total_price, status, extraction_issues").eq("user_id", context.userId),
    ]);
    return JSON.stringify({ exported_at: new Date().toISOString(), profile: profile.data, receipts: receipts.data ?? [], analyses: analyses.data ?? [], items: items.data ?? [] }, null, 2);
  });

export const deleteMyAccount = createServerFn({ method: "POST" })
  .middleware([legacyOnly, requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: files } = await supabaseAdmin.storage.from("receipts").list(context.userId, { limit: 1000 });
    if (files && files.length > 0) {
      await supabaseAdmin.storage.from("receipts").remove(files.map((f) => `${context.userId}/${f.name}`));
    }
    await supabaseAdmin.from("audit_log").insert({ actor_id: context.userId, action: "account.deleted", entity: "user", entity_id: context.userId });
    const { error } = await supabaseAdmin.auth.admin.deleteUser(context.userId);
    if (error) throw new Error("Suppression impossible");
    return { ok: true };
  });

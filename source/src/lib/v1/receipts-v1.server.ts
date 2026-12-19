// Tickets V1 côté serveur : lecture (simulée en local), décision, enregistrement atomique. Le serveur fait autorité.
import type { SupabaseClient } from "@supabase/supabase-js";
import { policySchema, type PolicyData } from "../policy-schema";
import { v1SimulationRefusal } from "./local-mode";
import { torontoDay } from "./price-provider";
import {
  planReceipt,
  simulatedReading,
  SIMULATED_OCR_MODEL,
  SIMULATED_OCR_PROVIDER,
  type MerchantRow,
} from "./receipt-v1";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type V1Db = SupabaseClient<any>;

export type AnalyzeOutcome = "saved" | "already_analyzed" | "unknown_receipt" | "ocr_unavailable";

/**
 * Lit et enregistre un ticket. En phase 2, seule la lecture SIMULÉE existe (base locale + DEALSCAN_V1_SIMULATION=true) :
 * aucun appel externe, aucune dépense. Sinon le ticket reste « en attente d'analyse ».
 */
export async function analyzeReceiptV1(
  admin: V1Db,
  receiptId: string,
  env: Record<string, string | undefined>,
  now = new Date(),
): Promise<AnalyzeOutcome> {
  if (v1SimulationRefusal(env)) return "ocr_unavailable";
  const { data: receipt, error } = await admin
    .from("receipts")
    .select("id,user_id,status")
    .eq("id", receiptId)
    .maybeSingle();
  if (error) throw new Error("receipt_unreadable");
  if (!receipt) return "unknown_receipt";
  if (receipt.status !== "pending_analysis") return "already_analyzed";

  const [merchants, policies, profile] = await Promise.all([
    admin.from("merchants").select("id,name,aliases"),
    admin.from("policies").select("id,merchant_id,data").eq("is_active", true),
    admin.from("profiles").select("is_member").eq("id", receipt.user_id).maybeSingle(),
  ]);
  if (merchants.error || policies.error || profile.error) throw new Error("reference_unreadable");
  const byMerchant = new Map<string, { id: string; data: PolicyData }>();
  for (const p of (policies.data ?? []) as { id: string; merchant_id: string; data: unknown }[]) {
    const parsed = policySchema.safeParse(p.data);
    if (!parsed.success) continue; // politique illisible = inconnue
    if (byMerchant.has(p.merchant_id))
      byMerchant.delete(p.merchant_id); // deux politiques actives = doute
    else byMerchant.set(p.merchant_id, { id: p.id, data: parsed.data });
  }

  const { extracted, normalized } = simulatedReading(torontoDay(now));
  const plan = planReceipt(
    normalized,
    (merchants.data ?? []) as MerchantRow[],
    byMerchant,
    (profile.data?.is_member as boolean | null) ?? null,
  );
  const payload = {
    provider: SIMULATED_OCR_PROVIDER,
    model: SIMULATED_OCR_MODEL,
    extracted,
    normalized,
    status: plan.status,
    failure_code: plan.failure_code,
    merchant_id: plan.merchant_id,
    merchant_name_raw: plan.merchant_name_raw,
    store_ref: plan.store_ref,
    purchase_date: plan.purchase_date,
    total_cents: plan.total_cents,
    currency: plan.currency,
    items: plan.items.map(({ not_watched: _n, ...i }) => i),
  };
  const { data, error: saveError } = await admin.rpc("v1_save_receipt_analysis", {
    p_receipt: receiptId,
    p_payload: payload,
  });
  if (saveError || typeof data !== "string") throw new Error("analysis_not_saved");
  return data as AnalyzeOutcome;
}

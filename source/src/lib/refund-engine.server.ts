import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { canTransition, type ClaimStatus } from "./refund-engine";
import type { WalletSummary } from "./wallet";

type Admin = SupabaseClient<Database>;
type Hist = { [k: string]: Json }[];

/** Somme des versements confirmés pour un achat : le registre DealScan est la seule source ; sans demande, 0 est justifié. */
export async function priorRefundsFor(admin: Admin, watchId: string) {
  const { data, error } = await admin.rpc("pe371_prior_refunds", { p_watch: watchId });
  if (error) throw error;
  // Ambiguous historical overlaps block new eligibility calculations.
  if (data === null) return null;
  const amount = Number(data);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("invalid_refund_total");
  return amount;
}

/** Une seule demande par achat (watch_id unique) ; relance = aucun doublon. */
export async function ensureClaim(admin: Admin, a: { id: string; watch_id: string; potential_amount: number }) {
  const { data: w } = await admin.from("price_watches").select("user_id,receipts(merchant_id,currency)").eq("id", a.watch_id).single();
  const r = w?.receipts as { merchant_id: string | null; currency: string } | null;
  if (!w || !r?.merchant_id) return null;
  const { data } = await admin.from("refund_claims").upsert({ watch_id: a.watch_id, assessment_id: a.id, user_id: w.user_id, merchant_id: r.merchant_id,
    claimed_amount: a.potential_amount, currency: r.currency }, { onConflict: "watch_id", ignoreDuplicates: true }).select("id");
  return data?.[0]?.id ?? null;
}

export async function learnRefundOutcome(admin: Admin, merchantId: string, outcome: Record<string, Json>) {
  const key = `refund_outcome:${merchantId}`;
  const { data: k } = await admin.from("receipt_knowledge").select("id,content,times_reused").eq("knowledge_type", "refund_outcome").eq("scope_key", key).maybeSingle();
  const prev = (k?.content ?? { outcomes: [] }) as { outcomes: Json[] };
  const content = { outcomes: [...prev.outcomes, outcome].slice(-200), provenance: "dealscan_claims", rights: "internal_use_and_mutualization" };
  if (k) await admin.from("receipt_knowledge").update({ content, times_reused: k.times_reused + 1, updated_at: new Date().toISOString() }).eq("id", k.id);
  else await admin.from("receipt_knowledge").insert({ knowledge_type: "refund_outcome", scope_key: key, content, validation_status: "observed" });
}

export async function transitionClaim(admin: Admin, claimId: string, to: ClaimStatus, refusalReason?: string) {
  const { data: cl } = await admin.from("refund_claims").select("status,history,merchant_id,created_at").eq("id", claimId).single();
  if (!cl) throw new Error("claim_not_found");
  if (cl.status === to) return { status: to, changed: false };
  if (!canTransition(cl.status as ClaimStatus, to)) throw new Error(`invalid_transition:${cl.status}->${to}`);
  const now = new Date().toISOString();
  const { data: changed, error } = await admin.from("refund_claims").update({ status: to, refusal_reason: to === "refused" ? refusalReason ?? null : null, updated_at: now,
    history: [...(cl.history as Hist), { to, at: now }] }).eq("id", claimId).eq("status", cl.status).select("id");
  if (error) throw error;
  if (!changed?.length) throw new Error("claim_concurrent_change");
  if (to === "accepted" || to === "refused") await learnRefundOutcome(admin, cl.merchant_id, { result: to, reason: refusalReason ?? null, at: now });
  return { status: to, changed: true };
}

/** Versement confirmé : clé (claim, référence) unique ; seul chemin vers « reçu ». */
export async function recordPayment(admin: Admin, claimId: string, paymentRef: string, amount: number) {
  if (!Number.isFinite(amount) || amount <= 0 || !paymentRef.trim()) throw new Error("invalid_payment");
  const { data, error } = await admin.rpc("ds_x1_record_payment", { p_claim: claimId, p_reference: paymentRef, p_amount: amount });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) throw new Error("payment_not_committed");
  const r = data as Record<string, Json | undefined>;
  if ((r["status"] !== "partially_received" && r["status"] !== "fully_received") || typeof r["receivedCents"] !== "number" || !Number.isSafeInteger(r["receivedCents"]) || r["receivedCents"] <= 0) throw new Error("invalid_payment_result");
  if (r["changed"] === true && r["status"] === "fully_received") {
    try {
      const { data: cl } = await admin.from("refund_claims").select("merchant_id,created_at").eq("id", claimId).single();
      if (cl) await learnRefundOutcome(admin, cl.merchant_id, { result: "fully_received", days_to_refund: Math.round((Date.now() - new Date(cl.created_at).getTime()) / 864e5), at: new Date().toISOString() });
    } catch { /* payment audit is durable */ }
  }
  return { status: r["status"], receivedCents: r["receivedCents"] };
}

/** Wallet d'un utilisateur, calculé uniquement depuis ses demandes et versements confirmés. */
export async function walletFor(admin: Admin, userId: string) {
  const { data, error } = await admin.rpc("pe371_wallet", { p_user: userId });
  if (error) throw error;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid_wallet_snapshot");
  const keys = ["receivedCents", "toConfirmCents", "eligibleCents", "claimInProgressCents", "potentialCents", "withdrawableCents", "reconciliationPendingCount"] as const;
  for (const key of keys) {
    const value = data[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("invalid_wallet_snapshot");
  }
  return data as unknown as WalletSummary & { reconciliationPendingCount: number };
}

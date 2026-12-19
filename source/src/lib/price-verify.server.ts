import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { assessEligibility, verifyPrice, type Evidence } from "./price-verify";
import { observationEvidenceMatches } from "./launch-price-contract";
import type { PolicyData } from "./policy-schema";
import { ensureClaim, priorRefundsFor } from "./refund-engine.server";

type Admin = SupabaseClient<Database>;

/** Vérifie une observation une seule fois (clé unique observation_id) puis évalue tous les achats compatibles
 * du même contexte : une vérification sert tous les acheteurs, sans nouvelle collecte. Aucune écriture Wallet. */
export async function verifyAndAssess(admin: Admin, observationId: string, evidence: Evidence, now = new Date()) {
  const { data: o } = await admin.from("price_observations").select("id,price_context_id,merchant_id,kind,unit_price,currency,observed_on,identity_confirmed,usage_rights,evidence").eq("id", observationId).single();
  if (!o?.price_context_id) return { verified: false, assessed: 0, reason: "context_unknown" };
  const { data: c } = await admin.from("price_contexts").select("id,variant_key,seller,zone_key,channel,currency,is_complete,merchant_id,products(gtin)").eq("id", o.price_context_id).single();
  if (!c) return { verified: false, assessed: 0, reason: "context_unknown" };
  if (!observationEvidenceMatches(o, c.merchant_id, evidence)) return { verified: false, assessed: 0, reason: "observation_evidence_mismatch" };
  const gtin = (c.products as { gtin: string } | null)?.gtin ?? "";
  const { data: cached, error: cacheError } = await admin.from("price_verifications")
    .select("id,passed,evidence,verified_unit_price").eq("observation_id", o.id).maybeSingle();
  if (cacheError) throw cacheError;
  const previous = cached?.evidence as Evidence | undefined;
  // Reuse only unchanged, still-valid evidence; never extend freshness on a retry.
  if (cached?.passed && previous && cached.verified_unit_price === o.unit_price
    && previous.currency === o.currency
    && (Object.keys(evidence) as (keyof Evidence)[]).every((key) => previous[key] === evidence[key])
    && verifyPrice({ ...previous, kind: o.kind }, { ...c, gtin }, now).passed) {
    return { verified: true, reused: true, ...(await assessContext(admin, c.id, cached.id, Number(cached.verified_unit_price), o.merchant_id, now)) };
  }
  const { passed, checks } = verifyPrice({ ...evidence, kind: o.kind }, { ...c, gtin }, now);
  const { data: v, error } = await admin.from("price_verifications").upsert({
    observation_id: o.id, price_context_id: c.id, passed, checks: checks as unknown as { [k: string]: Json }, evidence: evidence as unknown as unknown as { [k: string]: Json },
    verified_unit_price: passed ? evidence.unit_price : null, verified_at: now.toISOString(),
  }, { onConflict: "observation_id" }).select("id").single();
  if (error) throw error;
  if (!passed || !v) return { verified: false, assessed: 0, checks };
  return { verified: true, checks, ...(await assessContext(admin, c.id, v.id, Number(evidence.unit_price), o.merchant_id, now)) };
}

/** Applique la dernière vérification réussie à tous les achats compatibles du contexte (aussi aux nouveaux acheteurs). */
export async function assessContext(admin: Admin, contextId: string, verificationId: string, price: number, obsMerchant: string, now = new Date()) {
  const { data: c } = await admin.from("price_contexts").select("id,channel,merchant_id").eq("id", contextId).single();
  if (!c) return { assessed: 0, claims: 0 };
  const v = { id: verificationId };
  const o = { merchant_id: obsMerchant };
  const evidence = { unit_price: price };
  const { data: pol } = await admin.from("policies").select("id,data").eq("merchant_id", c.merchant_id).eq("is_active", true).order("version", { ascending: false }).limit(1).maybeSingle();
  const policy = (pol?.data ?? null) as PolicyData | null;
  const { data: watches } = await admin.from("price_watches").select("id,purchase_date,paid_unit_price,identity_confirmed,receipt_items(quantity)")
    .eq("price_context_id", contextId).eq("status", "watching").eq("identity_confirmed", true);
  let assessed = 0, claims = 0;
  for (const w of watches ?? []) {
    const qty = (w.receipt_items as { quantity: number | null } | null)?.quantity ?? null;
    const r = assessEligibility(policy, { purchase_date: w.purchase_date, paid_unit_price: Number(w.paid_unit_price), quantity: qty, channel: c.channel,
      prior_refunds: await priorRefundsFor(admin, w.id), excluded: null, same_merchant: o.merchant_id === c.merchant_id }, Number(evidence.unit_price), now.toISOString().slice(0, 10));
    const { data: a } = await admin.from("eligibility_assessments").upsert({ watch_id: w.id, verification_id: v.id, policy_id: pol?.id ?? null, status: r.status,
      reasons: r.reasons as string[], potential_amount: r.amount }, { onConflict: "watch_id,verification_id" }).select("id").single();
    assessed++;
    if (a && r.status === "eligible" && (await ensureClaim(admin, { id: a.id, watch_id: w.id, potential_amount: r.amount }))) claims++;
  }
  return { assessed, claims };
}

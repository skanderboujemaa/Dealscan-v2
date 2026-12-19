import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { linkBlockers, observationDecision, variantFromEvidence, type PriceScope } from "@/lib/merchant-matching";
import { policySchema } from "@/lib/policy-schema";
import { priceContextKey } from "@/lib/product-identity";
import { upsertMatch } from "@/lib/provider-knowledge.server";

import { matchesZone, sameCode } from "./ident/decision-core.ts";
import { uuidPages } from "./x1-pagination";

type Admin = SupabaseClient<Database>;
export type MerchantRecord = { gtin: string; itemId: string; title: string; brand: string | null };
const OBSERVATION_CHANNEL = "online";

/** Rattache les surveillances d'un produit au contexte où son prix est observé, quand toutes les conditions sont réunies.
 * L'achat (contexte, date, prix payé) n'est jamais modifié ; aucun fournisseur n'est appelé ; rien n'est activé ni facturé. */
export async function linkWatchesToObservation(admin: Admin, productId: string, merchantId: string, confirmedStore: string | null = null) {
  // Sans magasin confirmé, conserver la correspondance sans relier les achats à un prix.
  if (!confirmedStore) return {linked:0,blocked:0,reasons:["store_not_proven"]};
  const scope: PriceScope = "store_localized";
  const { data: match, error: matchError } = await admin.from("merchant_product_matches").select("id,variant_key,status").eq("product_id", productId).eq("merchant_id", merchantId).eq("status", "verified").order("verified_at", { ascending: false }).limit(1).maybeSingle();
  const { data: policies, error: policyError } = await admin.from("policies").select("id,data").eq("merchant_id", merchantId).eq("is_active", true).limit(2);
  if (matchError) throw matchError;
  if (policyError) throw policyError;
  // Politique absente ou ambiguë : inconnue, jamais supposée.
  const policyRow = policies?.length === 1 ? policies[0]! : null;
  const parsed = policyRow ? policySchema.partial().safeParse(policyRow.data) : null;
  const policy = parsed?.success ? { price_channels: parsed.data.price_channels ?? null } : null;
  const contexts = uuidPages((after) => {
    const q = admin.from("price_contexts").select("id,zone_key,channel,country,currency,seller").eq("product_id", productId).eq("merchant_id", merchantId).neq("channel", OBSERVATION_CHANNEL).order("id").limit(200);
    return after ? q.gt("id", after) : q;
  });
  const out = { linked: 0, blocked: 0, reasons: [] as string[] };
  for await (const page of contexts) for (const purchase of page) {
    if (!matchesZone(purchase.zone_key, confirmedStore)) {
      if (!out.reasons.includes("store_not_proven")) out.reasons.push("store_not_proven");
      continue;
    }
    const decision = observationDecision(policy, purchase.channel, OBSERVATION_CHANNEL);
    let observationId: string | null = null;
    const watches = uuidPages((after) => {
      const q = admin.from("price_watches").select("id,identity_confirmed").eq("price_context_id", purchase.id).order("id").limit(200);
      return after ? q.gt("id", after) : q;
    });
    for await (const batch of watches) {
      const accepted: string[] = [];
      for (const w of batch) {
        const reasons = linkBlockers({ identityConfirmed: w.identity_confirmed, matchVerified: !!match, variantKey: match?.variant_key || null, zoneKey: purchase.zone_key, decision, scope });
        if (reasons.length || !match) { out.blocked++; out.reasons = [...new Set([...out.reasons, ...reasons])]; continue; }
        accepted.push(w.id);
      }
      if (!accepted.length || !match) continue;
      if (!observationId) {
        const ctx = priceContextKey({ merchantId, productId, variantKey: match.variant_key, country: purchase.country, currency: purchase.currency, seller: purchase.seller, zoneKey: purchase.zone_key, channel: OBSERVATION_CHANNEL });
        const { data: existing, error: readError } = await admin.from("price_contexts").select("id").eq("context_key", ctx.key).maybeSingle();
        if (readError) throw readError;
        observationId = existing?.id ?? null;
        if (!observationId) {
          const { data: created, error } = await admin.from("price_contexts").upsert({ context_key: ctx.key, merchant_id: merchantId, product_id: productId, variant_key: ctx.variantKey, country: ctx.country, currency: ctx.currency, seller: ctx.seller, zone_key: ctx.zoneKey, channel: ctx.channel, is_complete: ctx.isComplete }, { onConflict: "context_key", ignoreDuplicates: true }).select("id").maybeSingle();
          if (error) throw error;
          if (created) observationId = created.id;
          else {
            const { data: found, error: findError } = await admin.from("price_contexts").select("id").eq("context_key", ctx.key).single();
            if (findError || !found) throw new Error("x1_context_not_persisted");
            observationId = found.id;
          }
        }
      }
      if (!observationId) throw new Error("x1_context_not_persisted");
      const contextId = observationId;
      const { error } = await admin.from("watch_observation_links").upsert(accepted.map(watchId => ({ watch_id: watchId, observation_context_id: contextId, match_id: match.id, purchase_channel: purchase.channel, observation_channel: OBSERVATION_CHANNEL, policy_id: policyRow?.id ?? null, basis: { decision, price_scope: scope } as NonNullable<Json> })), { onConflict: "watch_id" });
      if (error) throw error;
      out.linked += accepted.length;
    }
  }
  return out;
}

/** Enregistre la référence marchande d'un produit déjà identifié, confirmée par la fiche du fournisseur (même code-barres que le catalogue).
 * La variante vient des preuves d'identification ; sans preuve elle reste vide et la surveillance n'est pas rattachée. */
export async function recordMerchantMatch(admin: Admin, receiptItemId: string, record: MerchantRecord, provider: string, url: string, confirmedStore: string | null = null) {
  const { data: item } = await admin.from("receipt_items").select("product_id,receipt_id").eq("id", receiptItemId).maybeSingle();
  if (!item?.product_id) return { status: "product_not_identified" as const };
  const [{ data: product }, { data: receipt }] = await Promise.all([
    admin.from("products").select("id,gtin,quantity_label,source").eq("id", item.product_id).maybeSingle(),
    admin.from("receipts").select("merchant_id").eq("id", item.receipt_id).maybeSingle(),
  ]);
  if (!product || !receipt?.merchant_id) return { status: "product_not_identified" as const };
  if (!sameCode(product.gtin,record.gtin)) return { status: "barcode_mismatch" as const };
  const variant = variantFromEvidence({ quantityLabel: product.quantity_label, merchantTitle: record.title });
  const now = new Date().toISOString();
  const { error } = await admin.from("merchant_product_matches").upsert({
    merchant_id: receipt.merchant_id, product_id: product.id, provider, variant_key: variant?.key ?? "", merchant_ref: record.itemId, url, title: record.title,
    gtin: product.gtin, status: "verified", verified_at: now, updated_at: now,
    evidence: { barcode: "record_matches_catalogue", brand: record.brand, variantSource: variant?.source ?? null, catalogueSource: product.source, rights: "internal_only" } as NonNullable<Json>,
  }, { onConflict: "merchant_id,product_id,provider" });
  if (error) throw error;
  // Mémoire fournisseur partagée par le relevé de prix : même forme que les autres correspondances.
  await upsertMatch(admin, provider, product.gtin, { status: "confirmed", upc: product.gtin, item_id: record.itemId, title: record.title, variant_key: variant?.key ?? "" }, true);
  const links = await linkWatchesToObservation(admin, product.id, receipt.merchant_id, confirmedStore);
  // Une surveillance nouvellement rattachée est relevée par le planificateur général, sans programmation propre au produit.
  if (links.linked > 0) await (admin as unknown as { rpc(n: string, a: Record<string, unknown>): Promise<{ error: unknown }> }).rpc("schedule_collection_wake", { p_delay_seconds: 300 }).then(() => undefined, () => undefined);
  return { status: "matched" as const, variantProven: !!variant, ...links };
}

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { ticketObservationKind, unitPriceOf } from "./price-database";
import { verifyAndAssess } from "./price-verify.server";
import type { Evidence } from "./price-verify";

type Admin = SupabaseClient<Database>;
import { allUuidPages, chunks } from "./x1-pagination";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Transforme les lignes identifiées d'un ticket en observations (sans donnée personnelle) et en surveillances.
 * Idempotent : clés uniques, retraitement et relance ne dupliquent rien. */
export async function recordReceiptPrices(admin: Admin, receiptId: string, options: {skipLegacyRadar?: boolean; itemIds?: string[]} = {}) {
  const m = { observations: 0, watches: 0, signals: 0, contextsExamined: 0, incompleteKept: 0 };
  const { data: r, error: receiptError } = await admin.from("receipts").select("id,user_id,merchant_id,currency,purchase_date,file_hash").eq("id", receiptId).single();
  if (receiptError) throw receiptError;
  if (!r?.merchant_id || !r.purchase_date) return { skipped: "context_unknown", metrics: m };
  if (options.itemIds?.length === 0) return { metrics: m };
  const readItems = (ids: string[] | null) => allUuidPages((after) => {
    let q = admin.from("receipt_items")
      .select("id,line_number,unit_price,total_price,quantity,price_context_id,product_alias_id,identification_status")
      .eq("receipt_id", receiptId).eq("line_kind", "product").not("product_alias_id", "is", null).order("id").limit(200);
    if (ids) q = q.in("id", ids);
    return after ? q.gt("id", after) : q;
  });
  const items = options.itemIds ? [] as Awaited<ReturnType<typeof readItems>> : await readItems(null);
  if (options.itemIds) for (const ids of chunks([...new Set(options.itemIds)])) items.push(...await readItems(ids));
  const ctxIds = new Set<string>();
  for (const i of items ?? []) {
    const price = unitPriceOf(i); if (price == null) continue;
    const confirmed = i.identification_status === "confirmed";
    // Même fichier = même achat : la clé ne dépend ni du compte ni de la version d'analyse.
    const obsKey = sha(`ticket:${r.file_hash}:${i.line_number}`);
    const { data: o, error: obsError } = await admin.from("price_observations").upsert({
      observation_key: obsKey, price_context_id: i.price_context_id, product_alias_id: i.product_alias_id, merchant_id: r.merchant_id,
      kind: ticketObservationKind(), source: "community_ticket", identity_confirmed: confirmed, observed_on: r.purchase_date,
      unit_price: price, currency: r.currency,
    }, { onConflict: "observation_key" }).select("id").single();
    if (obsError) throw obsError;
    if (o) m.observations++;
    const watchKey = sha(`watch:${r.id}:${i.line_number}`);
    const { data: existing, error: readError } = await admin.from("price_watches").select("id").eq("watch_key", watchKey).maybeSingle();
    if (readError) throw readError;
    if (existing) {
      // Do not change an already authorized watch's context, identity, dates or credits on replay.
      // Refresh only an unmonitored watch, subject to authorization guard below.
      const { data: auth, error: authError } = await admin.from("monitoring_authorizations").select("watch_id").eq("watch_id", existing.id).limit(1);
      if (authError) throw authError;
      if (!auth?.length) {
        const { error: refreshError } = await admin.from("price_watches").update({price_context_id: i.price_context_id, product_alias_id: i.product_alias_id, identity_confirmed: confirmed}).eq("id", existing.id).eq("status", "not_monitored");
        if (refreshError) throw refreshError;
      }
      if (i.price_context_id) ctxIds.add(i.price_context_id);
      continue;
    }
    const { data: w, error: watchError } = await admin.from("price_watches").upsert({
      watch_key: watchKey, price_context_id: i.price_context_id, product_alias_id: i.product_alias_id,
      receipt_item_id: i.id, receipt_id: r.id, user_id: r.user_id, identity_confirmed: confirmed, purchase_date: r.purchase_date,
      paid_unit_price: price, watch_until: r.purchase_date,
    }, { onConflict: "watch_key", ignoreDuplicates: true }).select("id").single();
    if (watchError && watchError.code !== "PGRST116") throw watchError;
    if (w) m.watches++;
    if (i.price_context_id) ctxIds.add(i.price_context_id);
  }
  if (options.skipLegacyRadar) return { metrics: m };
  for (const c of ctxIds) { const s = await reexamineContext(admin, c); m.contextsExamined++; m.signals += s.signals; if (!s.complete) m.incompleteKept++; }
  return { metrics: m };
}

/** Compare toutes les observations et surveillances d'un contexte. Rappelé quand un contexte devient complet :
 * les observations conservées servent alors à tous les acheteurs concernés, sans aucun traitement externe. */
export async function reexamineContext(admin: Admin, contextId: string) {
  const { data: ctx } = await admin.from("price_contexts").select("id,is_complete,currency").eq("id", contextId).single();
  if (!ctx?.is_complete) return { complete: false, signals: 0 };
  const { data: signals, error } = await admin.rpc("price_radar_context", { p_context: contextId });
  if (error) throw error;
  // Mutualisation : une vérification déjà réussie dans ce contexte sert aussi les nouveaux acheteurs, sans nouvelle collecte.
  const { data: v } = await admin.from("price_verifications").select("id,verified_unit_price,observation_id,evidence")
    .eq("price_context_id", contextId).eq("passed", true).order("verified_at", { ascending: false }).limit(1).maybeSingle();
  if (v?.verified_unit_price != null && v.observation_id && v.evidence && typeof v.evidence === "object" && !Array.isArray(v.evidence))
    await verifyAndAssess(admin, v.observation_id, v.evidence as unknown as Evidence);
  return { complete: true, signals: signals ?? 0 };
}

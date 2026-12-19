import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import type { PolicyData } from "./policy-schema";
import { onlinePricesFor, receiptStores } from "./bluecart.server";
import { classifyReceiptCode } from "./product-identity";
import { learnRefundOutcome, priorRefundsFor } from "./refund-engine.server";
import { quantitiesProvenByItemCount, QUANTITY_FROM_ITEM_COUNT } from "./receipt-engine";
import { assessOnlineDrop, nextHistory, OPPORTUNITY_TITLE, pushStatusFor, REFUNDED_STATUS, type HistoryEntry } from "./refund-opportunity";

import { usableOpportunityPrice, newestOpportunityEvidence } from "./x1-observation";

type Admin = SupabaseClient<Database>;
const CONTROL_KEY = "opportunity_sync";
const money = (n: number) => new Intl.NumberFormat("fr-CA", { style: "currency", currency: "CAD" }).format(n);

function loadWatchPage(admin: Admin, today: string, cursor: string | null) {
  const page = admin.from("price_watches")
      .select("id,user_id,receipt_id,receipt_item_id,purchase_date,paid_unit_price,watch_until,product_aliases(gtin,receipt_code),receipt_items!price_watches_receipt_item_id_fkey(quantity,raw_description,line_number,line_kind),receipts(merchant_id,currency,merchants(official_domain))")
      .eq("status", "watching").gte("watch_until", today).order("id").limit(200);
  return cursor ? page.gt("id", cursor) : page;
}

/** Relie les baisses en ligne déjà relevées aux achats surveillés : admissibilité selon la politique existante,
 * une opportunité privée par achat, une notification par nouveau prix. Aucun appel externe, aucune écriture
 * dans les prix partagés, les demandes ou le Wallet ; la surveillance continue. */
export async function syncOnlineOpportunities(admin: Admin, now = new Date()) {
  const summary = { examined: 0, opened: 0, updated: 0, ended: 0, notified: 0 };
  if (process.env["DEALSCAN_LAUNCH_PILOT_TICK"] === "1") return summary;
  const today = now.toISOString().slice(0, 10);
  const gtinOf = (w: { product_aliases: unknown }) => {
    const a = w.product_aliases as { gtin: string | null; receipt_code: string } | null;
    return a ? a.gtin ?? classifyReceiptCode(a.receipt_code).gtinCandidates[0] ?? null : null;
  };
  const online = await onlinePricesFor(admin);
  let cursor: string | null = null;
  for (;;) {
    const { data: watches, error } = await loadWatchPage(admin, today, cursor);
    if (error) throw error;
    if (!watches?.length) break;
    const stores = await receiptStores(admin, watches.map((w) => w.receipt_id));
    const { data: existing, error: existingError } = await admin.from("refund_opportunities")
      .select("id,watch_id,status,observed_unit_price,history,updated_at,evidence")
      .in("watch_id", watches.map((w) => w.id));
    if (existingError) throw existingError;
    const known = new Map((existing ?? []).map((o) => [o.watch_id, o]));
  const policies = new Map<string, { id: string; data: PolicyData } | null>();
  const channels = new Map<string, string | null>();
  const proven = new Map<string, Set<number>>();
  const allows = new Map<string, boolean>();

  for (const w of watches) {
    // Frais de caisse : jamais surveillés. Le prix retenu est celui du contexte de cet achat (magasin du ticket).
    if ((w.receipt_items as { line_kind?: string } | null)?.line_kind === "fee") continue;
    // Remboursement déjà déclaré reçu pour cet achat : la fiche est acquise, jamais rouverte ni recomptée.
    if (known.get(w.id)?.status === REFUNDED_STATUS) continue;
    const price = online.priceFor(gtinOf(w), stores.get(w.receipt_id) ?? null);
    const paid = Number(w.paid_unit_price);
    const old = known.get(w.id);
    const receiptDomain = (w.receipts as { merchants: { official_domain: string | null } | null } | null)?.merchants?.official_domain;
    // Missing, foreign, failed or older observations cannot close a valid fiche.
    if (!price || !usableOpportunityPrice(price, receiptDomain, now)) continue;
    const lastObserved = newestOpportunityEvidence(old?.evidence);
    if (lastObserved && (Date.parse(price.observedAt) < Date.parse(lastObserved) || (old?.status === "ended" && Date.parse(price.observedAt) === Date.parse(lastObserved)))) continue;
    if (!Number.isFinite(paid) || paid <= 0) continue;
    if (!(paid > price.price)) {
      if (old?.status === "to_confirm_in_store" && lastObserved && Date.parse(price.observedAt) > Date.parse(lastObserved)) {
        const { data: ended, error: endError } = await admin.from("refund_opportunities").update({ status: "ended", updated_at: new Date().toISOString(),
          evidence: { ...((old.evidence ?? {}) as Record<string, Json>), closed_observed_at: price.observedAt },
          history: nextHistory((old.history ?? []) as HistoryEntry[], { status: old.status, price: Number(old.observed_unit_price) }, null, now.toISOString()) as NonNullable<Json> })
          .eq("id", old.id).eq("status", "to_confirm_in_store").eq("updated_at", old.updated_at).select("id");
        if (endError) throw endError;
        summary.ended += ended?.length ?? 0;
      }
      continue;
    }
    summary.examined++;
    const receipt = w.receipts as { merchant_id: string | null; currency: string; merchants: { official_domain: string | null } | null } | null;
    const item = w.receipt_items as { quantity: number | null; raw_description: string; line_number: number } | null;
    if (!receipt?.merchant_id) continue;
    // Quantité non lue : retenue seulement si le ticket lui-même la prouve (nombre d'articles imprimé), puis mémorisée.
    let quantity = item?.quantity ?? null;
    if (quantity == null && item) {
      if (!proven.has(w.receipt_id)) proven.set(w.receipt_id, await provenUnitsOf(admin, w.receipt_id));
      if (proven.get(w.receipt_id)?.has(item.line_number)) {
        quantity = 1;
        const { data: row } = await admin.from("receipt_items").select("extraction_issues").eq("id", w.receipt_item_id).single();
        const issues = Array.isArray(row?.extraction_issues) ? row.extraction_issues : [];
        await admin.from("receipt_items").update({ quantity: 1, extraction_issues: [...issues.filter((i) => i !== QUANTITY_FROM_ITEM_COUNT), QUANTITY_FROM_ITEM_COUNT] }).eq("id", w.receipt_item_id).is("quantity", null);
      }
    }
    if (!policies.has(receipt.merchant_id)) {
      const { data: pol, error: policyError } = await admin.from("policies").select("id,data").eq("merchant_id", receipt.merchant_id).eq("is_active", true)
        .order("version", { ascending: false }).limit(1).maybeSingle();
      if (policyError) throw policyError;
      policies.set(receipt.merchant_id, pol ? { id: pol.id, data: pol.data as PolicyData } : null);
    }
    if (!channels.has(w.receipt_id)) {
      // Canal réel de l'achat : celui d'un contexte du même ticket portant un numéro de magasin imprimé ; sinon inconnu.
      const { data: siblings, error: siblingsError } = await admin.from("price_watches").select("price_contexts(zone_key,channel)").eq("receipt_id", w.receipt_id).not("price_context_id", "is", null).limit(20);
      if (siblingsError) throw siblingsError;
      const ctx = (siblings ?? []).map((s) => s.price_contexts as { zone_key: string; channel: string } | null).find((c) => c?.zone_key.startsWith("store:"));
      channels.set(w.receipt_id, ctx?.channel ?? null);
    }
    const policy = policies.get(receipt.merchant_id) ?? null;
    const decision = assessOnlineDrop(policy?.data ?? null, {
      purchase_date: w.purchase_date, paid_unit_price: paid, quantity, channel: channels.get(w.receipt_id) ?? null,
      prior_refunds: await priorRefundsFor(admin, w.id), price: price.price, observed_on: price.observedAt.slice(0, 10), localized: price.localized,
      same_merchant: !!price.site && price.site === receipt.merchants?.official_domain,
    });
    if (!decision.open) continue;
    const previous = known.get(w.id);
    const values = {
      watch_id: w.id, user_id: w.user_id, receipt_id: w.receipt_id, receipt_item_id: w.receipt_item_id, merchant_id: receipt.merchant_id,
      policy_id: policy?.id ?? null, status: "to_confirm_in_store", reasons: decision.reasons as NonNullable<Json>, paid_unit_price: paid,
      observed_unit_price: price.price, quantity, potential_amount: decision.amount, currency: receipt.currency,
      claim_deadline: w.watch_until, updated_at: new Date().toISOString(),
      history: nextHistory((previous?.history ?? []) as HistoryEntry[], previous ? { status: previous.status, price: Number(previous.observed_unit_price) } : null,
        { price: price.price, amount: decision.amount }, now.toISOString()) as NonNullable<Json>,
      evidence: {
        source: `prix en ligne ${price.site}`, site: price.site, url: price.url, item_id: price.itemId, upc: price.upc, title: price.title, was_price: price.wasPrice, promotion: price.promotion,
        in_stock: price.inStock, observed_at: price.observedAt, store: price.store, location: price.location, receipt_label: item?.raw_description ?? null,
      } as NonNullable<Json>,
    };
    const { data: saved, error: saveError } = previous
      ? await admin.from("refund_opportunities").update(values).eq("id", previous.id).neq("status", REFUNDED_STATUS).eq("updated_at", previous.updated_at).select("id").maybeSingle()
      : await admin.from("refund_opportunities").upsert(values, { onConflict: "watch_id", ignoreDuplicates: true }).select("id").maybeSingle();
    if (saveError) throw saveError;
    if (!saved) continue; // concurrent confirmation or another sync won; never overwrite
    if (previous) summary.updated++; else summary.opened++;
    // Une notification par achat et par prix relevé : une relance ne duplique rien, une nouvelle baisse prévient à nouveau.
    if (!allows.has(w.user_id)) {
      const { data: profile } = await admin.from("profiles").select("notifications_enabled").eq("id", w.user_id).maybeSingle();
      allows.set(w.user_id, profile?.notifications_enabled !== false);
    }
    const { data: note, error: noteError } = await admin.from("notifications").upsert({
      push_status: pushStatusFor(allows.get(w.user_id) === true, false),
      user_id: w.user_id, kind: "refund_opportunity", title: OPPORTUNITY_TITLE, opportunity_id: saved.id, receipt_id: w.receipt_id,
      body: `${price.title ?? item?.raw_description ?? "Produit"} : ${money(price.price)} au lieu de ${money(paid)} payés. Jusqu'à ${money(decision.amount)} à réclamer.`,
      dedupe_key: `refund_opportunity:${w.id}:${Math.round(price.price * 100)}`,
    }, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id");
    if (noteError) throw noteError;
    if (note?.length) summary.notified++;
  }
    cursor = watches[watches.length - 1]!.id;
  }
  summary.ended += await expireOpportunities(admin, today);
  return summary;
}

function loadExpiryPage(admin: Admin, today: string, cursor: string | null) {
  const page = admin.from("refund_opportunities").select("id,status,observed_unit_price,history,updated_at")
      .eq("status", "to_confirm_in_store").lt("claim_deadline", today).order("id").limit(200);
  return cursor ? page.gt("id", cursor) : page;
}

// Expiry does not depend on a successful provider observation or a watch page.
async function expireOpportunities(admin: Admin, today: string) {
  let cursor: string | null = null;
  let count = 0;
  for (;;) {
    const { data, error } = await loadExpiryPage(admin, today, cursor);
    if (error) throw error;
    if (!data?.length) return count;
    for (const o of data) {
      const at = new Date().toISOString();
      const { data: ended, error: endError } = await admin.from("refund_opportunities").update({ status: "ended", updated_at: at,
        history: nextHistory((o.history ?? []) as HistoryEntry[], { status: o.status, price: Number(o.observed_unit_price) }, null, at) as NonNullable<Json> })
        .eq("id", o.id).eq("status", "to_confirm_in_store").eq("updated_at", o.updated_at).select("id");
      if (endError) throw endError;
      count += ended?.length ?? 0;
    }
    cursor = data[data.length - 1]!.id;
  }
}

async function provenUnitsOf(admin: Admin, receiptId: string) {
  const [{ data: analysis }, { data: items }] = await Promise.all([
    admin.from("receipt_analyses").select("raw_ocr_text").eq("receipt_id", receiptId).eq("is_current", true).maybeSingle(),
    admin.from("receipt_items").select("line_number,line_kind,quantity,total_price").eq("receipt_id", receiptId),
  ]);
  return quantitiesProvenByItemCount((items ?? []).map((i) => ({ lineNumber: i.line_number, kind: i.line_kind, quantity: i.quantity == null ? null : Number(i.quantity), hasAmount: i.total_price != null })), analysis?.raw_ocr_text ?? "");
}

/** Passage planifié : ne recalcule que si un prix a été relevé depuis le dernier passage (une lecture légère sinon). */
export async function syncOpportunitiesIfPricesChanged(admin: Admin) {
  if (process.env["DEALSCAN_LAUNCH_PILOT_TICK"] === "1") return { status: "unchanged" as const };
  const [{ data: latest, error: latestError }, { data: control, error: controlError }] = await Promise.all([
    admin.from("product_source_lookups").select("fetched_at").like("gtin", "item:%").order("fetched_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("engine_controls").select("details").eq("engine_key", CONTROL_KEY).maybeSingle(),
  ]);
  if (latestError || controlError) throw latestError ?? controlError;
  const last = (control?.details as { last_item_at?: string } | null)?.last_item_at ?? null;
  if (!latest || (last && new Date(latest.fetched_at) <= new Date(last))) {
    await expireOpportunities(admin, new Date().toISOString().slice(0, 10));
    return { status: "unchanged" as const };
  }
  const summary = await syncOnlineOpportunities(admin);
  const { error: saveControlError } = await admin.from("engine_controls").upsert({ engine_key: CONTROL_KEY, details: { last_item_at: latest.fetched_at, last_run: summary }, updated_at: new Date().toISOString() }, { onConflict: "engine_key" });
  if (saveControlError) throw saveControlError;
  return { status: "synced" as const, ...summary };
}

/** Fiche complète d'une opportunité, réservée à son propriétaire. */
export async function opportunityFor(admin: Admin, id: string, userId: string) {
  const { data: o } = await admin.from("refund_opportunities").select("*").eq("id", id).eq("user_id", userId).maybeSingle();
  if (!o) return null;
  const [{ data: receipt }, { data: watch }, { data: policy }] = await Promise.all([
    admin.from("receipts").select("id,purchase_date,total_amount,storage_path,mime_type,merchants(name)").eq("id", o.receipt_id).eq("user_id", userId).maybeSingle(),
    admin.from("price_watches").select("status,watch_until").eq("id", o.watch_id).maybeSingle(),
    o.policy_id ? admin.from("policies").select("id,data").eq("id", o.policy_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  if (!receipt) return null;
  const p = (policy?.data ?? null) as PolicyData | null;
  const e = o.evidence as Record<string, string | number | boolean | null>;
  const text = (k: string) => (typeof e[k] === "string" ? (e[k] as string) : null);
  return {
    id: o.id, status: o.status, reasons: o.reasons as string[], paid: Number(o.paid_unit_price), observed: Number(o.observed_unit_price),
    quantity: o.quantity == null ? null : Number(o.quantity), amount: Number(o.potential_amount), currency: o.currency,
    receivedAmount: o.received_amount == null ? null : Number(o.received_amount), receivedAt: o.received_at,
    claimDeadline: o.claim_deadline, detectedAt: o.detected_at, updatedAt: o.updated_at,
    history: (o.history ?? []) as HistoryEntry[],
    watching: watch?.status === "watching", watchUntil: watch?.watch_until ?? null,
    receipt: { id: receipt.id, purchaseDate: receipt.purchase_date, total: receipt.total_amount == null ? null : Number(receipt.total_amount),
      storagePath: receipt.storage_path, mimeType: receipt.mime_type, merchant: (receipt.merchants as { name: string } | null)?.name ?? null },
    proof: { label: text("receipt_label"), title: text("title"), upc: text("upc"), itemId: text("item_id"), observedAt: text("observed_at"),
      site: text("site"), url: text("url"), store: text("store"), location: text("location"), promotion: text("promotion"), wasPrice: typeof e["was_price"] === "number" ? e["was_price"] : null },
    policy: policy && p ? { id: policy.id, days: p.days ?? null, claim: p.claim ?? null, conditions: p.conditions ?? null, exclusions: p.exclusions ?? null, sources: p.source_urls ?? [] } : null,
  };
}

/** All financial writes are atomic in PostgreSQL, including history and audit. */
type RefundWriteResult =
  | { status: "refunded" | "corrected" | "unchanged"; amount: number; max: null }
  | { status: "not_found" | "already_refunded" | "not_refunded" | "invalid_amount" | "amount_too_high"; max: number | null };
async function writeDeclaredRefund(admin: Admin, id: string, userId: string, amount: number, correct: boolean): Promise<RefundWriteResult> {
  if (!Number.isFinite(amount) || Math.round(amount * 100) <= 0) return { status: "invalid_amount", max: null };
  const { data, error } = await admin.rpc("ds_x1_declare_refund", { p_id: id, p_user: userId, p_amount: amount, p_correct: correct });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) throw new Error("Enregistrement sécurisé du remboursement impossible");
  const r = data as Record<string, Json | undefined>;
  if ((r["status"] === "refunded" || r["status"] === "corrected" || r["status"] === "unchanged") && typeof r["amount"] === "number" && Number.isFinite(r["amount"])) return { status: r["status"], amount: r["amount"], max: null };
  if (r["status"] === "not_found" || r["status"] === "already_refunded" || r["status"] === "not_refunded" || r["status"] === "invalid_amount" || r["status"] === "amount_too_high") return { status: r["status"], max: typeof r["max"] === "number" ? r["max"] : null };
  throw new Error("Réponse financière invalide");
}
export async function declareRefundReceived(admin: Admin, id: string, userId: string, amount: number) {
  const result = await writeDeclaredRefund(admin, id, userId, amount, false);
  if (result.status === "refunded") {
    // A learning failure cannot undo or misreport a committed financial operation.
    try {
      const { data: o } = await admin.from("refund_opportunities").select("merchant_id,potential_amount,detected_at").eq("id", id).eq("user_id", userId).maybeSingle();
      if (o?.merchant_id) await learnRefundOutcome(admin, o.merchant_id, { result: "declared_received", amount: result.amount, potential: Number(o.potential_amount), days_to_refund: Math.round((Date.now() - new Date(o.detected_at).getTime()) / 864e5), at: new Date().toISOString() });
    } catch { /* audit_log remains the durable financial record */ }
  }
  return result;
}
export async function correctDeclaredRefund(admin: Admin, id: string, userId: string, amount: number) {
  return writeDeclaredRefund(admin, id, userId, amount, true);
}

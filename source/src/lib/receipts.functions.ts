import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { checkReceiptFile, receiptStoragePath, sha256Hex } from "./receipt-file";

const fileInput = z.object({
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  mime: z.string().min(1).max(100),
  size: z.number().int().positive(),
  source: z.enum(["camera", "upload"]),
});

/** Step 1: server-side duplicate check before any upload. */
export const prepareReceipt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => fileInput.parse(d))
  .handler(async ({ data, context }) => {
    const check = checkReceiptFile(data.mime, data.size);
    if (!check.ok) return { status: "invalid" as const, code: check.code, reason: check.reason };
    const { data: existing } = await context.supabase
      .from("receipts")
      .select("id")
      .eq("user_id", context.userId)
      .eq("file_hash", data.hash)
      .maybeSingle();
    if (existing) return { status: "duplicate" as const, receiptId: existing.id };
    return { status: "ready" as const, path: receiptStoragePath(context.userId, data.hash, data.mime) };
  });

/** Step 2: after upload, the server re-checks the bytes and queues a durable analysis job. */
export const registerReceipt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => fileInput.parse(d))
  .handler(async ({ data, context }) => {
    const check = checkReceiptFile(data.mime, data.size);
    if (!check.ok) return { status: "invalid" as const, code: check.code, reason: check.reason };
    const path = receiptStoragePath(context.userId, data.hash, data.mime);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: uploadedFile, error: downloadError } = await supabaseAdmin.storage.from("receipts").download(path);
    if (downloadError || !uploadedFile) return { status: "invalid" as const, code: "notFound" as const, reason: "Fichier introuvable." };
    const uploadedBytes = await uploadedFile.arrayBuffer();
    if (uploadedBytes.byteLength !== data.size) return { status: "invalid" as const, code: "sizeMismatch" as const, reason: "La taille du fichier reçu ne correspond pas." };
    const serverHash = await sha256Hex(uploadedBytes);
    if (serverHash !== data.hash) return { status: "invalid" as const, code: "hashMismatch" as const, reason: "L'empreinte du fichier reçu ne correspond pas." };

    const { data: receipt, error } = await supabaseAdmin
      .from("receipts")
      .insert({ user_id: context.userId, file_hash: data.hash, storage_path: path, mime_type: data.mime, file_size: data.size, source: data.source })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23505") {
        const { data: dup } = await supabaseAdmin.from("receipts").select("id").eq("user_id", context.userId).eq("file_hash", data.hash).single();
        return { status: "duplicate" as const, receiptId: dup?.id ?? "" };
      }
      console.error(error);
      throw new Error("Impossible d'enregistrer le ticket");
    }
    const { error: jobError } = await supabaseAdmin.from("jobs").upsert({
      kind: "receipt_ocr",
      receipt_id: receipt.id,
      user_id: context.userId,
      idempotency_key: `receipt_ocr:${receipt.id}`,
      checkpoint: "received",
      next_action: "Lecture OCR",
    }, { onConflict: "idempotency_key" });
    if (jobError) {
      await supabaseAdmin.from("receipts").update({ status: "failed" }).eq("id", receipt.id);
      throw new Error("Impossible de planifier l'analyse du ticket");
    }
    await supabaseAdmin.from("audit_log").insert({ actor_id: context.userId, action: "receipt.created", entity: "receipt", entity_id: receipt.id, details: { source: data.source, size: data.size } });
    return { status: "created" as const, receiptId: receipt.id };
  });

/** Explicit owner-controlled retry; never invoked by a page render. */
export const retryReceiptAnalysis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ receiptId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: receipt } = await context.supabase.from("receipts").select("id").eq("id", data.receiptId).eq("user_id", context.userId).maybeSingle();
    if (!receipt) return { status: "not_found" as const };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: job } = await supabaseAdmin.from("jobs").select("id, status, lease_expires_at")
      .eq("receipt_id", data.receiptId).eq("kind", "receipt_ocr").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (job?.status === "running" && job.lease_expires_at && new Date(job.lease_expires_at) > new Date()) return { status: "already_running" as const };
    const values = {
      status: "queued",
      attempts: 0,
      run_after: new Date().toISOString(),
      deadline_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      last_error: null,
      lease_owner: null,
      lease_expires_at: null,
      completed_at: null,
      next_action: "Lecture OCR",
      updated_at: new Date().toISOString(),
    };
    if (job) {
      const { error } = await supabaseAdmin.from("jobs").update(values).eq("id", job.id);
      if (error) throw error;
    } else {
      const { error } = await supabaseAdmin.from("jobs").insert({
        ...values,
        kind: "receipt_ocr",
        receipt_id: data.receiptId,
        user_id: context.userId,
        idempotency_key: `receipt_ocr:${data.receiptId}`,
      });
      if (error) throw error;
    }
    await supabaseAdmin.from("receipts").update({ status: "pending_analysis" }).eq("id", data.receiptId);
    await supabaseAdmin.from("receipt_analyses").update({ status: "queued", last_error: null, updated_at: new Date().toISOString() })
      .eq("receipt_id", data.receiptId).eq("is_current", true);
    return { status: "queued" as const };
  });

const nullableText = z.string().trim().max(200).nullable();
const nullableAmount = z.number().finite().min(-100000).max(100000).nullable();

export const correctReceiptItem = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({
    itemId: z.string().uuid(),
    raw_description: z.string().trim().min(1).max(200),
    merchant_reference: nullableText,
    quantity: nullableAmount,
    total_price: nullableAmount,
  }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: item } = await context.supabase.from("receipt_items")
      .select("id, receipt_id, raw_description, merchant_reference, quantity, total_price, original_values")
      .eq("id", data.itemId).eq("user_id", context.userId).maybeSingle();
    if (!item) return { status: "not_found" as const };
    const before = { raw_description: item.raw_description, merchant_reference: item.merchant_reference, quantity: item.quantity, total_price: item.total_price };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("receipt_items").update({
      raw_description: data.raw_description,
      merchant_reference: data.merchant_reference || null,
      quantity: data.quantity,
      total_price: data.total_price,
      status: "user_corrected",
      original_values: item.original_values ?? before,
      corrected_at: new Date().toISOString(),
    }).eq("id", item.id);
    if (error) throw error;
    await supabaseAdmin.from("audit_log").insert({
      actor_id: context.userId, action: "receipt_item.corrected", entity: "receipt_items", entity_id: item.id,
      details: { receiptId: item.receipt_id, before, after: { raw_description: data.raw_description, merchant_reference: data.merchant_reference, quantity: data.quantity, total_price: data.total_price } },
    });
    // Première correction d'une ligne : signal d'apprentissage observé par enseigne, jamais une règle.
    if (!item.original_values) {
      const fields = (Object.keys(before) as (keyof typeof before)[]).filter((k) => (before[k] ?? null) !== ((k === "merchant_reference" ? data[k] || null : data[k]) ?? null));
      const { recordCorrectionLearning } = await import("./learning.server");
      await recordCorrectionLearning(supabaseAdmin, item.receipt_id, fields).catch((e: unknown) => console.error("correction learning failed", String(e)));
    }
    return { status: "corrected" as const };
  });

export const correctReceiptPurchaseDate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ receiptId: z.string().uuid(), purchaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: receipt } = await context.supabase.from("receipts").select("id, purchase_date, original_purchase_date")
      .eq("id", data.receiptId).eq("user_id", context.userId).maybeSingle();
    if (!receipt) return { status: "not_found" as const };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.from("receipts").update({
      purchase_date: data.purchaseDate,
      original_purchase_date: receipt.original_purchase_date ?? receipt.purchase_date,
      corrected_at: new Date().toISOString(),
    }).eq("id", receipt.id);
    if (error) throw error;
    await supabaseAdmin.from("audit_log").insert({
      actor_id: context.userId, action: "receipt.purchase_date_corrected", entity: "receipts", entity_id: receipt.id,
      details: { before: receipt.purchase_date, after: data.purchaseDate },
    });
    return { status: "corrected" as const };
  });

/** Real engine results for one receipt; server-side because price, eligibility and watch tables are not client-readable. */
export const getReceiptEngineState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ receiptId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: watches, error } = await supabaseAdmin.from("price_watches")
      .select("id, receipt_item_id, status, watch_until, price_context_id, paid_unit_price, product_aliases(gtin, receipt_code, status), receipt_items!price_watches_receipt_item_id_fkey!inner(line_kind)").neq("receipt_items.line_kind", "fee")
      .eq("receipt_id", data.receiptId).eq("user_id", context.userId).neq("status", "not_monitored");
    if (error) throw new Error("Lecture des moteurs impossible");
    const ids = (watches ?? []).map((w) => w.id);
    if (ids.length === 0) return { lines: [], nextCheckAt: null, creditsSuspended: false };
    // Prix en ligne relevés par le fournisseur de l'enseigne (environnement isolé) : affichés comme indicatifs, jamais comme vérifiés.
    const { monitoringFor } = await import("./watch-status.server");
    const { classifyReceiptCode } = await import("./product-identity");
    const gtinOf = (w: { product_aliases: unknown }) => {
      const a = w.product_aliases as { gtin: string | null; receipt_code: string } | null;
      return a ? a.gtin ?? classifyReceiptCode(a.receipt_code).gtinCandidates[0] ?? null : null;
    };
    const contextIds = (watches ?? []).map((w) => w.price_context_id).filter((v): v is string => !!v);
    const { data: opportunities } = await supabaseAdmin.from("refund_opportunities").select("id, watch_id, status, potential_amount, claim_deadline").in("watch_id", ids).eq("user_id", context.userId);
    const [signals, assessments, claims, sources] = await Promise.all([
      supabaseAdmin.from("price_signals").select("watch_id, observation_id, difference, nature, observed_unit_price, created_at").in("watch_id", ids).neq("status", "invalidated"),
      supabaseAdmin.from("eligibility_assessments").select("watch_id, verification_id, status, potential_amount, created_at").in("watch_id", ids),
      supabaseAdmin.from("refund_claims").select("id, watch_id, status, claimed_amount").in("watch_id", ids),
      // Source de prix réelle : un prix non issu d'un ticket, autorisé, relevé depuis moins de 3 jours pour le même contexte.
      supabaseAdmin.from("price_observations").select("price_context_id").in("price_context_id", contextIds).neq("kind", "paid")
        .eq("usage_rights", "internal_use_and_mutualization").gte("observed_on", new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)),
    ]);
    const live = new Set((sources.data ?? []).map((s) => s.price_context_id));
    // Statut réel de chaque surveillance : dernier relevé, relecture du jour, crédits disponibles chez la source.
    const { byWatch, prices } = await monitoringFor(supabaseAdmin, (watches ?? []).map((w) => ({ id: w.id, receiptId: data.receiptId, status: w.status, watchUntil: w.watch_until,
      gtin: gtinOf(w), paid: Number.isFinite(Number(w.paid_unit_price)) ? Number(w.paid_unit_price) : null, verifiedSource: !!w.price_context_id && live.has(w.price_context_id), identified: (w.product_aliases as { status?: string } | null)?.status === "confirmed" })));
    const monitors = [...byWatch.values()];
    if (signals.error || assessments.error || claims.error) throw new Error("Lecture des moteurs impossible");
    const [observations, verifications, payments] = await Promise.all([
      supabaseAdmin.from("price_observations").select("id, observed_on, source").in("id", (signals.data ?? []).map((s) => s.observation_id)),
      supabaseAdmin.from("price_verifications").select("id, passed, verified_unit_price, verified_at").in("id", (assessments.data ?? []).map((a) => a.verification_id)),
      supabaseAdmin.from("refund_payments").select("claim_id, amount").in("claim_id", (claims.data ?? []).map((c) => c.id)),
    ]);
    if (observations.error || verifications.error || payments.error) throw new Error("Lecture des moteurs impossible");
    const newest = <T extends { watch_id: string; created_at: string }>(rows: T[], id: string) =>
      rows.filter((r) => r.watch_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
    return {
      nextCheckAt: monitors.map((m) => m.nextCheckAt).filter((v): v is string => !!v).sort()[0] ?? null,
      creditsSuspended: monitors.some((m) => m.monitor === "suspended_credits"),
      lines: (watches ?? []).map((w) => {
        const price = prices.get(w.id) ?? null;
        const paid = Number(w.paid_unit_price);
        const signal = newest(signals.data ?? [], w.id);
        const observation = signal ? (observations.data ?? []).find((o) => o.id === signal.observation_id) ?? null : null;
        const assessment = newest(assessments.data ?? [], w.id);
        const verification = assessment ? (verifications.data ?? []).find((v) => v.id === assessment.verification_id) ?? null : null;
        const claim = (claims.data ?? []).find((c) => c.watch_id === w.id) ?? null;
        const opportunity = (opportunities ?? []).find((o) => o.watch_id === w.id && o.status === "to_confirm_in_store") ?? null;
        return {
          opportunity: opportunity ? { id: opportunity.id, amount: Number(opportunity.potential_amount), claimDeadline: opportunity.claim_deadline } : null,
          itemId: w.receipt_item_id,
          identified: byWatch.get(w.id)?.identified ?? false,
          monitor: byWatch.get(w.id)?.monitor ?? ("expired" as const),
          lastCheckedAt: byWatch.get(w.id)?.lastCheckedAt ?? null,
          lineNextCheckAt: byWatch.get(w.id)?.nextCheckAt ?? null,
          watchStatus: w.status,
          watchUntil: w.watch_until,
          sourceReady: !!w.price_context_id && live.has(w.price_context_id),
          online: price ? { ...price, drop: Number.isFinite(paid) && paid > price.price ? Math.round((paid - price.price) * 100) / 100 : 0 } : null,
          signal: signal ? { difference: Number(signal.difference), nature: signal.nature, unitPrice: Number(signal.observed_unit_price), observedOn: observation?.observed_on ?? null, source: observation?.source ?? null } : null,
          verification: verification ? { passed: verification.passed, unitPrice: verification.verified_unit_price == null ? null : Number(verification.verified_unit_price), verifiedAt: verification.verified_at } : null,
          eligibility: assessment ? { status: assessment.status, potentialAmount: Number(assessment.potential_amount) } : null,
          claim: claim ? {
            status: claim.status, claimedAmount: Number(claim.claimed_amount),
            received: (payments.data ?? []).filter((x) => x.claim_id === claim.id).reduce((sum, x) => sum + Number(x.amount), 0),
          } : null,
        };
      }),
    };
  });

/** Mes tickets : pour chaque ticket, produits commerciaux, identifiés, réellement surveillés, en identification, suspendus et frais de caisse. */
export const getMyWatchSummaries = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: items, error }, { data: watches, error: watchError }] = await Promise.all([
      supabaseAdmin.from("receipt_items").select("receipt_id, line_kind, total_price").eq("user_id", context.userId).in("line_kind", ["product", "fee"]).limit(5000),
      supabaseAdmin.from("price_watches").select("id, receipt_id, status, watch_until, paid_unit_price, product_aliases(gtin, receipt_code, status), receipt_items!price_watches_receipt_item_id_fkey!inner(line_kind)").neq("receipt_items.line_kind", "fee").eq("user_id", context.userId).neq("status", "not_monitored").limit(5000),
    ]);
    if (error || watchError) throw new Error("Lecture des surveillances impossible");
    const { monitoringFor } = await import("./watch-status.server");
    const { classifyReceiptCode } = await import("./product-identity");
    const { byWatch } = await monitoringFor(supabaseAdmin, (watches ?? []).map((w) => {
      const a = w.product_aliases as { gtin: string | null; receipt_code: string; status: string } | null;
      return { id: w.id, receiptId: w.receipt_id, status: w.status, watchUntil: w.watch_until, gtin: a ? a.gtin ?? classifyReceiptCode(a.receipt_code).gtinCandidates[0] ?? null : null,
        paid: Number.isFinite(Number(w.paid_unit_price)) ? Number(w.paid_unit_price) : null, identified: a?.status === "confirmed" };
    }));
    const receiptIds = [...new Set((items ?? []).map((i) => i.receipt_id))];
    return receiptIds.map((receiptId) => {
      const mine = (watches ?? []).filter((w) => w.receipt_id === receiptId).map((w) => byWatch.get(w.id)).filter((m) => !!m);
      const count = (...kinds: string[]) => mine.filter((m) => kinds.includes(m.monitor)).length;
      return { receiptId,
        products: (items ?? []).filter((i) => i.receipt_id === receiptId && i.line_kind === "product" && i.total_price != null).length,
        fees: (items ?? []).filter((i) => i.receipt_id === receiptId && i.line_kind === "fee").length,
        identified: mine.filter((m) => m.identified).length, watched: count("active", "drop"), identifying: count("identifying"),
        suspended: count("suspended_credits", "suspended_policy"), failed: count("refresh_failed"), unavailable: count("source_unavailable"), expired: count("expired") };
    });
  });

export const deleteReceipt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ receiptId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { deleteOwnedReceipt } = await import("./receipt-delete.server");
    return deleteOwnedReceipt(supabaseAdmin, data.receiptId, context.userId);
  });

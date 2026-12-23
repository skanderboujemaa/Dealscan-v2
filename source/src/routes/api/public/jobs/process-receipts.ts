import { createFileRoute } from "@tanstack/react-router";
import { legacyFrozenResponse } from "@/lib/legacy-freeze";
import { z } from "zod";
import { processPriceAutomation } from "@/lib/automation.server";
import { replayLearning } from "@/lib/learning.server";
import { BLUECART_KEY, SCAVIO_KEY, acquireOfferLease, blueCartPilotPending, lookupFreeBarcodeNames, releaseOfferLease, runBlueCartPilotStep, runOfferPass } from "@/lib/bluecart.server";
import { SCAVIO_PROFILE } from "@/lib/scavio.server";
import { BLUECART_PROFILE } from "@/lib/bluecart.server";
import { collectionSettings, planDailyCollections, runCollectionPass } from "@/lib/price-collection.server";
import { storedLineKind } from "@/lib/checkout-fees";
import { reevaluateChangedIdentities } from "@/lib/provider-knowledge.server";
import { syncOpportunitiesIfPricesChanged } from "@/lib/refund-opportunity.server";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import type { Json } from "@/integrations/supabase/types";
import {
  businessFacts,
  businessFingerprint,
  centsToUnits,
  classifyBusinessDuplicate,
  lineStatus,
  normalizeReceipt,
  quantitiesProvenByItemCount,
  QUANTITY_FROM_ITEM_COUNT,
  receiptExtractionSchema,
  type DuplicateVerdict,
  type NormalizedReceipt,
  type ReceiptExtraction,
} from "@/lib/receipt-engine";

const bodySchema = z.object({ identityToken: z.string().uuid().optional(), batchSize: z.number().int().min(1).max(2).optional(), token: z.string().uuid().optional(), reidentify: z.string().uuid().optional(), task: z.literal("bluecart_pilot").optional() }).default({});
class PermanentReceiptError extends Error {}

function safeError(error: unknown): string {
  if (error instanceof z.ZodError) return "Le résultat OCR n'a pas respecté le format structuré attendu.";
  return error instanceof Error ? error.message.slice(0, 500) : "Erreur de traitement inconnue";
}

function asJson(value: unknown): NonNullable<Json> {
  return value as NonNullable<Json>;
}

export const Route = createFileRoute("/api/public/jobs/process-receipts")({
  server: {
    handlers: {
      POST: async ({ request }) => {
    const frozen = legacyFrozenResponse(); if (frozen) return frozen; // V1 : ancien moteur gelé
        const isolated = process.env["DEALSCAN_MONITORING_PREVIEW"] === "1";
        const isolatedOcr = isolated && process.env["DEALSCAN_DEV_OCR_ONLY"] === "1";
        if (process.env["DEALSCAN_LAUNCH_PILOT_TICK"] === "1" && !isolated)
          return new Response("Pilot requires isolated preview", {status:503});
        if (isolated && !isolatedOcr) return new Response("Preview: receipt worker disabled", {status:503});
        const body = bodySchema.parse(await request.json().catch(() => ({})));
        if (isolated && body.task) return new Response("Legacy offer worker disabled", {status:503});
        const workerId = crypto.randomUUID();
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        if (body.identityToken) {
          const { runIdentityQueue } = await import("@/lib/identity-queue.server");
          return runIdentityQueue(supabaseAdmin, body.identityToken, isolated, process.env["DEALSCAN_DEV_OPEN_CATALOG"] === "1");
        }
        const { OcrProviderError } = await import("@/lib/receipt-ocr-anthropic");
        if (body.reidentify) {
          // Reprise de l'identification d'un ticket déjà lu : aucune lecture OCR, aucun fournisseur marchand, appelant authentifié.
          const authFailure = await authenticateCronRequest(request);
          if (authFailure) return authFailure;
          try {
            const { data: analysis, error } = await supabaseAdmin.from("receipt_analyses").select("id").eq("receipt_id",body.reidentify).eq("is_current",true).single();
            if (error || !analysis) return new Response("Analysis unavailable",{status:404});
            const raw = supabaseAdmin as unknown as {rpc(n:string,a:object):PromiseLike<{data:unknown;error:unknown}>};
            const queued=await raw.rpc("ds_identity_enqueue",{p_analysis:analysis.id});
            if(queued.error)throw new Error("enqueue failed");
            await raw.rpc("ds_identity_wake",{});
            return Response.json({status:"queued", count:queued.data, transport:"disabled"});
          } catch (e) { console.error("reidentify failed", safeError(e)); return new Response("Reidentify unavailable", { status: 503 }); }
        }

        if (!body.token) {
          // Passage planifié: filet de reprise seulement. Il répond tout de suite et ne lit jamais de ticket lui-même,
          // car le déclencheur coupe la connexion après 5 s et l'hébergement annule alors le traitement.
          const authFailure = await authenticateCronRequest(request);
          if (authFailure) return authFailure;
          const { data: tickControl } = await supabaseAdmin.from("engine_controls").select("*").eq("engine_key", "receipt_worker").single();
          let paused = tickControl?.status === "paused";
          if (paused && tickControl?.paused_until && new Date(tickControl.paused_until) <= new Date()) {
            await supabaseAdmin.from("engine_controls").update({ status: "active", pause_reason: null, paused_until: null, consecutive_failures: 0, updated_at: new Date().toISOString() }).eq("engine_key", "receipt_worker");
            paused = false;
          }
          let woken = 0;
          if (!paused) {
            const { data: count, error: wakeError } = await supabaseAdmin.rpc("wake_receipt_worker");
            if (wakeError) console.error("receipt worker wake failed", wakeError.message);
            woken = count ?? 0;
          }
          // Independent identity recovery even if no new receipt arrives. SQL control starts paused.
          const identityRpc = supabaseAdmin as unknown as {rpc(n:string,a:object):PromiseLike<{data:unknown;error:unknown}>};
          const identityWake = await Promise.resolve(identityRpc.rpc("ds_identity_wake", {})).catch(() => ({data:0,error:true}));
          if (identityWake.error) console.error("identity queue wake failed");
          if (isolatedOcr) return Response.json({status: "ocr_wake_only", woken, identityWoken: identityWake.error ? 0 : identityWake.data, transport: "disabled"});
          // DataForSEO reste soumis à son interrupteur.
          const tickAutomation = await processPriceAutomation(supabaseAdmin, process.env).catch((error: unknown) => {
            console.error("price automation failed", safeError(error));
            return { status: "retry_next_run" as const };
          });
          // Apprentissage permanent : rejeu borné, sans OCR, IA ni appel externe.
          const learning = await replayLearning(supabaseAdmin).catch((error: unknown) => {
            console.error("learning replay failed", safeError(error));
            return { status: "retry_next_run" as const };
          });
          // Surveillance quotidienne : le passage planifié ne fait que planifier (une tâche par contexte et par cycle) et réveiller ; l'exécution tourne à part.
          // La relecture des prix ne passe que par la file (budgets, verrous, contextes) : l'ancien moteur ne la reprend que si la file est désactivée explicitement.
          const collection = await planDailyCollections(supabaseAdmin, [SCAVIO_PROFILE, BLUECART_PROFILE]).catch((error: unknown) => {
            console.error("price collection planning failed", safeError(error));
            return { status: "failed" as const, pending: 0 };
          });
          const queued = collection.status !== "disabled";
          // Identification : Scavio (prix localisés) passe avant BlueCart ; le même réveil sert à tout.
          const bluecart = await blueCartPilotPending(supabaseAdmin, process.env, BLUECART_PROFILE, queued).catch(() => ({ pending: false, status: "retry_next_run" as const, used: 0 }));
          const scavio = await blueCartPilotPending(supabaseAdmin, process.env, SCAVIO_PROFILE, queued).catch(() => ({ pending: false, status: "retry_next_run" as const, used: 0 }));
          if (collection.pending > 0 || scavio.pending || (bluecart.pending && scavio.status !== "busy")) {
            const { error: pilotWakeError } = await supabaseAdmin.rpc("wake_bluecart_pilot");
            if (pilotWakeError) console.error("bluecart pilot wake failed", pilotWakeError.message);
          }
          // Mémoire évolutive : seules les identités modifiées depuis le dernier passage sont réévaluées, sans appel externe.
          const knowledge = await reevaluateChangedIdentities(supabaseAdmin, [BLUECART_KEY, SCAVIO_KEY]).catch(() => ({ status: "retry_next_run" as const }));
          // Continuité du parcours : une baisse relevée devient une opportunité privée et une notification, sans appel externe.
          const opportunities = await syncOpportunitiesIfPricesChanged(supabaseAdmin).catch((error: unknown) => {
            console.error("opportunity sync failed", safeError(error));
            return { status: "retry_next_run" as const };
          });
          return Response.json({ status: paused ? "paused" : "acknowledged", woken, automation: tickAutomation, learning, collection, bluecart, scavio, knowledge, opportunities });
        }

        // Réveil émis par la base: jeton à usage unique; c'est la base qui tient la connexion pendant la lecture.
        const { data: wake } = await supabaseAdmin.from("job_wakeups").delete()
          .eq("token", body.token).gt("created_at", new Date(Date.now() - 600_000).toISOString()).select("token");
        if (!wake || wake.length === 0) return new Response("Unauthorized", { status: 401 });
        if (body.task === "bluecart_pilot") {
          const failed = (error: unknown) => { console.error("offer pilot failed", safeError(error)); return { status: "failed" as const }; };
          // Sources gratuites de codes-barres d'abord : elles orientent la recherche sans consommer de crédits.
          await lookupFreeBarcodeNames(supabaseAdmin).catch(failed);
          // Autant d'exécutions simultanées que le forfait le plus large l'autorise (1 aujourd'hui) ; la base borne chaque fournisseur à sa propre concurrence.
          const profiles = [SCAVIO_PROFILE, BLUECART_PROFILE];
          const settings = await collectionSettings(supabaseAdmin, profiles).catch(() => null);
          const lease = await acquireOfferLease(supabaseAdmin, settings?.slots ?? 1);
          if (!lease) return Response.json({ status: "pilot", pilot: { status: "busy" } });
          const started = Date.now();
          try {
            // 1. Surveillance : tâches de relevé de la file, réservées une à une.
            const queued = settings?.enabled === true;
            const collected = queued ? await runCollectionPass(supabaseAdmin, process.env, profiles, `${lease}:${crypto.randomUUID()}`).catch(failed) : { status: "disabled" as const };
            // 2. Identification, avec le temps restant : Scavio d'abord, BlueCart pour ce que Scavio n'a pas pu résoudre.
            const collectedOk = settings?.enabled !== false;
            const pass = await runOfferPass([
              { key: SCAVIO_KEY, step: () => runBlueCartPilotStep(supabaseAdmin, process.env, { queueRefresh: collectedOk }, SCAVIO_PROFILE).catch(failed) },
              { key: BLUECART_KEY, step: () => runBlueCartPilotStep(supabaseAdmin, process.env, { queueRefresh: collectedOk }).catch(failed) },
            ], { budgetMs: Math.max(0, 75_000 - (Date.now() - started)) });
            return Response.json({ status: "pilot", collected, pilot: pass });
          } finally {
            await releaseOfferLease(supabaseAdmin, lease);
          }
        }
        const automation = { status: "skipped" as const };
        const { data: control } = await supabaseAdmin.from("engine_controls").select("*").eq("engine_key", "receipt_worker").single();
        if (control?.status === "paused") return Response.json({ status: "paused", processed: 0, automation });

        // Un ticket par exécution: le parallélisme vient du nombre d'exécutions, plafonné dans claim_receipt_jobs.
        const { data: jobs, error: claimError } = await supabaseAdmin.rpc("claim_receipt_jobs", {
          p_worker: workerId,
          p_batch_size: 1,
          p_lease_seconds: 300,
        });
        if (claimError) throw claimError;
        if (!jobs || jobs.length === 0) return Response.json({ status: "idle", processed: 0, automation });

        const summary = { status: "completed", processed: 0, completed: 0, retry: 0, deadLetter: 0, paused: 0 };

        for (const job of jobs) {
          const jobStartedAt = Date.now();
          if (!job.receipt_id || !job.user_id) {
            await supabaseAdmin.from("jobs").update({ status: "dead_letter", last_error: "Tâche sans ticket ou propriétaire", lease_owner: null, lease_expires_at: null }).eq("id", job.id);
            summary.deadLetter += 1;
            continue;
          }
          const receiptId = job.receipt_id;
          const userId = job.user_id;
          let analysisId: string | null = null;

          const record = async (event: string, checkpoint: string, details: Record<string, unknown> = {}, durationMs?: number) => {
            await supabaseAdmin.from("job_events").insert({
              job_id: job.id,
              receipt_id: receiptId,
              user_id: userId,
              event,
              checkpoint,
              details: asJson(details),
              ...(durationMs == null ? {} : { duration_ms: Math.round(durationMs) }),
            });
            await supabaseAdmin.from("jobs").update({
              checkpoint,
              next_action: event,
              lease_expires_at: new Date(Date.now() + 600_000).toISOString(),
              updated_at: new Date().toISOString(),
            }).eq("id", job.id).eq("lease_owner", workerId);
            await supabaseAdmin.from("engine_controls").update({
              lease_expires_at: new Date(Date.now() + 600_000).toISOString(),
              updated_at: new Date().toISOString(),
            }).eq("engine_key", "receipt_worker").eq("lease_owner", workerId);
          };

          try {
            const { data: receipt, error: receiptError } = await supabaseAdmin.from("receipts").select("*").eq("id", receiptId).eq("user_id", userId).single();
            if (receiptError || !receipt) throw new Error("Ticket introuvable.");

            let { data: analysis } = await supabaseAdmin.from("receipt_analyses").select("*").eq("receipt_id", receiptId).eq("is_current", true).maybeSingle();
            if (!analysis) {
              const { data: created, error } = await supabaseAdmin.from("receipt_analyses").insert({
                receipt_id: receiptId,
                user_id: userId,
                status: "running",
                checkpoint: "received",
                started_at: new Date().toISOString(),
              }).select("*").single();
              if (error) throw error;
              analysis = created;
            } else {
              const { data: updated, error } = await supabaseAdmin.from("receipt_analyses").update({
                status: "running",
                last_error: null,
                started_at: analysis.started_at ?? new Date().toISOString(),
                updated_at: new Date().toISOString(),
              }).eq("id", analysis.id).select("*").single();
              if (error) throw error;
              analysis = updated;
            }
            analysisId = analysis.id;
            await supabaseAdmin.from("receipts").update({ status: "analyzing" }).eq("id", receiptId);
            await record("receipt.started", "received", { attempt: job.attempts });

            const { data: knowledge, error: knowledgeError } = await supabaseAdmin
              .from("receipt_knowledge").select("id, content, times_reused")
              .eq("validation_status", "validated").order("times_reused", { ascending: false }).limit(20);
            if (knowledgeError) throw knowledgeError;
            const hints = (knowledge ?? []).map((entry) => JSON.stringify(entry.content));
            await record("knowledge.checked", "knowledge_checked", { entriesReused: hints.length });

            let extracted: ReceiptExtraction;
            let ocrReused = false;
            let ocrMetrics: Record<string, unknown> = typeof analysis.metrics === "object" && analysis.metrics != null && !Array.isArray(analysis.metrics)
              ? { ...analysis.metrics }
              : {};
            if (analysis.raw_ocr_text && analysis.extracted && ["ocr_completed", "extraction_validated", "normalized", "duplicate_checked", "completed"].includes(analysis.checkpoint)) {
              extracted = receiptExtractionSchema.parse(analysis.extracted);
              ocrReused = true;
            } else {
              if (isolatedOcr && process.env["DEALSCAN_DEV_OCR_BILLING_APPROVED"] !== "1") {
                throw new PermanentReceiptError("OCR payant non autorisé pour ce pilote.");
              }
              if (receipt.mime_type === "image/heic" || receipt.mime_type === "image/heif") {
                throw new PermanentReceiptError("Le format HEIC doit être converti en JPEG avant la lecture OCR.");
              }
              const { readReceiptWithAI, ReceiptOcrValidationError, assertReceiptOcrReady } = await import("@/lib/receipt-ocr.server");
              // Clé et modèle vérifiés avant toute réservation : sans clé, rien n'est réservé ni envoyé (le worker se met en pause).
              assertReceiptOcrReady(process.env);
              const { data: file, error: downloadError } = await supabaseAdmin.storage.from("receipts").download(receipt.storage_path);
              if (downloadError || !file) throw new Error("Le fichier privé est temporairement inaccessible.");
              const bytes = await file.arrayBuffer();
              // Reserve durably before a potentially billable dispatch. Never retry an ambiguous call.
              const { data: reserved, error: reservationError } = await supabaseAdmin.rpc("reserve_receipt_ocr_call", {
                p_job: job.id, p_analysis: analysis.id, p_worker: workerId,
              });
              if (reservationError) throw new PermanentReceiptError("Réservation OCR non confirmée : vérifier avant toute nouvelle lecture.");
              if (!reserved) throw new PermanentReceiptError("Lecture OCR déjà engagée, bail expiré ou plafond atteint : vérification nécessaire, aucun nouvel appel.");
              // Reload durable metrics so later writes cannot erase the reservation.
              const { data: reservedAnalysis, error: readReservationError } = await supabaseAdmin.from("receipt_analyses")
                .select("metrics").eq("id", analysis.id).single();
              if (readReservationError || !reservedAnalysis || !reservedAnalysis.metrics || typeof reservedAnalysis.metrics !== "object" || Array.isArray(reservedAnalysis.metrics)) {
                throw new PermanentReceiptError("Réservation OCR enregistrée mais non relue : vérification nécessaire.");
              }
              ocrMetrics = { ...reservedAnalysis.metrics };
              let result;
              try {
                result = await readReceiptWithAI({ bytes, mimeType: receipt.mime_type, knowledgeHints: hints, correlationId: job.id });
              } catch (error) {
                if (error instanceof OcrProviderError) throw error;
                if (error instanceof ReceiptOcrValidationError) {
                  await supabaseAdmin.from("receipt_analyses").update({
                    raw_ocr_text: error.rawText,
                    extracted: asJson(error.payload ?? { invalid: true }),
                    checkpoint: "ocr_completed",
                    last_error: safeError(error),
                    updated_at: new Date().toISOString(),
                  }).eq("id", analysis.id);
                }
                throw new PermanentReceiptError(safeError(error));
              }
              extracted = result.extracted;
              ocrMetrics = { ...ocrMetrics, ocrMs: result.durationMs, aiCalls: Number(ocrMetrics["aiCalls"] ?? 0) + 1, providerRunId: result.runId, ocrUsage: result.usage, ocrModel: result.model, ocrServedModel: result.servedModel, ocrBillingStatus: "unknown", ocrRecordedAt: new Date().toISOString() };
              const { data: saved, error: saveOcrError } = await supabaseAdmin.from("receipt_analyses").update({
                provider: result.provider,
                model: result.model,
                raw_ocr_text: extracted.rawText,
                extracted: asJson(extracted),
                checkpoint: "ocr_completed",
                metrics: asJson(ocrMetrics),
                updated_at: new Date().toISOString(),
              }).eq("id", analysis.id).select("*").single();
              if (saveOcrError) throw saveOcrError;
              analysis = saved;
              // Sauvegarder la lecture payante avant les écritures accessoires.
              await Promise.all((knowledge ?? []).map((entry) => supabaseAdmin.from("receipt_knowledge").update({
                times_reused: entry.times_reused + 1,
                last_used_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              }).eq("id", entry.id)));
              await record("ocr.completed", "ocr_completed", { durationMs: result.durationMs, runId: result.runId }, result.durationMs);
            }

            await record("extraction.validated", "extraction_validated", { lineCount: extracted.lines.length, ocrReused });
            const normalized = normalizeReceipt(extracted);
            const reconciliationStatus = normalized.reconciliation.status;
            await supabaseAdmin.from("receipt_analyses").update({
              normalized: asJson(normalized),
              reconciliation: asJson(normalized.reconciliation),
              checkpoint: "normalized",
              updated_at: new Date().toISOString(),
            }).eq("id", analysis.id);

            // Quantité non imprimée : retenue seulement si le nombre d'articles imprimé sur le ticket la prouve.
            const provenUnits = quantitiesProvenByItemCount(normalized.lines.map((l) => ({ lineNumber: l.lineNumber, kind: storedLineKind(l.kind, l.description), quantity: l.quantity, hasAmount: l.totalPriceCents != null })), extracted.rawText);
            const itemRows = normalized.lines.map((line) => ({
              analysis_id: analysis.id,
              receipt_id: receiptId,
              user_id: userId,
              line_number: line.lineNumber,
              line_kind: storedLineKind(line.kind, line.description),
              raw_description: line.description,
              normalized_description: line.description,
              merchant_reference: line.merchantReference,
              upc: line.upc,
              ean: line.ean,
              sku: line.sku,
              quantity: provenUnits.has(line.lineNumber) ? 1 : line.quantity,
              unit_price: centsToUnits(line.unitPriceCents),
              total_price: centsToUnits(line.totalPriceCents),
              status: lineStatus(line, normalized.lines),
              extraction_issues: asJson([...(line.totalPriceCents == null ? ["Montant inconnu"] : []), ...(provenUnits.has(line.lineNumber) ? [QUANTITY_FROM_ITEM_COUNT] : [])]),
            }));
            const { error: itemsError } = await supabaseAdmin.from("receipt_items").upsert(itemRows, { onConflict: "analysis_id,line_number" });
            if (itemsError) throw itemsError;

            const facts = businessFacts(normalized);
            const { data: previousReceipts, error: previousError } = await supabaseAdmin
              .from("receipts").select("id, normalized_data")
              .eq("user_id", userId).neq("id", receiptId).not("normalized_data", "is", null)
              .order("created_at", { ascending: false }).limit(100);
            if (previousError) throw previousError;
            let duplicate: DuplicateVerdict = { status: "none", reasons: [] };
            let duplicateOf: string | null = null;
            for (const previous of previousReceipts ?? []) {
              const previousNormalized = previous.normalized_data as unknown as NormalizedReceipt;
              const verdict = classifyBusinessDuplicate(facts, businessFacts(previousNormalized));
              if (verdict.status === "certain") {
                duplicate = verdict;
                duplicateOf = previous.id;
                break;
              }
              if (verdict.status === "probable" && duplicate.status === "none") {
                duplicate = verdict;
                duplicateOf = previous.id;
              }
            }
            await record("duplicate.checked", "duplicate_checked", { status: duplicate.status, reasons: duplicate.reasons });

            const { data: merchants, error: merchantsError } = await supabaseAdmin.from("merchants").select("id, name, country").limit(1000);
            if (merchantsError) throw merchantsError;
            const merchantName = normalized.merchant.name?.trim().toLocaleUpperCase("fr-CA");
            const merchant = (merchants ?? []).find((entry) => entry.name.trim().toLocaleUpperCase("fr-CA") === merchantName) ?? null;
            const hasLineReview = normalized.lines.some((line) => lineStatus(line, normalized.lines) === "needs_review");
            const finalReceiptStatus = duplicate.status === "certain"
              ? "duplicate"
              : duplicate.status === "probable"
                ? "action_required"
                : reconciliationStatus !== "balanced" || hasLineReview || !merchant || !normalized.purchase.date || normalized.totals.totalCents == null
                  ? "needs_review"
                  : "completed";
            const fingerprint = businessFingerprint(facts);
            const { error: receiptUpdateError } = await supabaseAdmin.from("receipts").update({
              merchant_id: merchant?.id ?? null,
              purchase_date: normalized.purchase.date,
              total_amount: centsToUnits(normalized.totals.totalCents),
              ...(normalized.purchase.currency ? { currency: normalized.purchase.currency } : {}),
              status: finalReceiptStatus,
              business_fingerprint: fingerprint,
              duplicate_of_id: duplicateOf,
              duplicate_status: duplicate.status,
              duplicate_reasons: asJson(duplicate.reasons),
              normalized_data: asJson(normalized),
              analysis_version: analysis.version,
              ocr_completed_at: new Date().toISOString(),
            }).eq("id", receiptId);
            if (receiptUpdateError) throw receiptUpdateError;

            if (merchant && reconciliationStatus === "balanced") {
              const scopeKey = merchant.id;
              const { data: currentKnowledge } = await supabaseAdmin.from("receipt_knowledge").select("content")
                .eq("knowledge_type", "merchant_layout").eq("scope_key", scopeKey).eq("version", 1).maybeSingle();
              const previousContent = currentKnowledge?.content && typeof currentKnowledge.content === "object" && !Array.isArray(currentKnowledge.content)
                ? currentKnowledge.content as Record<string, unknown>
                : {};
              const previousKinds = Array.isArray(previousContent["lineKinds"]) ? previousContent["lineKinds"].filter((x): x is string => typeof x === "string") : [];
              const lineKinds = [...new Set([...previousKinds, ...normalized.lines.map((line) => line.kind)])].sort();
              const { error: learningError } = await supabaseAdmin.from("receipt_knowledge").upsert({
                knowledge_type: "merchant_layout",
                scope_key: scopeKey,
                country: merchant.country,
                content: asJson({ merchantName: merchant.name, lineKinds, currency: normalized.purchase.currency, reconciliation: "balanced" }),
                validation_status: "validated",
                version: 1,
                updated_at: new Date().toISOString(),
              }, { onConflict: "knowledge_type,scope_key,version" });
              if (learningError) throw learningError;
            }

            const totalMs = Date.now() - jobStartedAt;
            const finalMetrics = { ...ocrMetrics, totalMs, knowledgeEntriesReused: ocrReused ? 0 : hints.length, ocrReused, lineCount: normalized.lines.length };
            const { error: completeError } = await supabaseAdmin.from("receipt_analyses").update({
              status: "completed", checkpoint: "completed", completed_at: new Date().toISOString(),
              metrics: asJson(finalMetrics), updated_at: new Date().toISOString(),
            }).eq("id", analysis.id);
            if (completeError) throw completeError;
            await supabaseAdmin.from("jobs").update({
              status: "completed", checkpoint: "completed", next_action: null,
              completed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
              lease_owner: null, lease_expires_at: null, metrics: asJson(finalMetrics), last_error: null,
            }).eq("id", job.id).eq("lease_owner", workerId);
            await record("receipt.completed", "completed", { status: finalReceiptStatus, totalMs, ocrReused }, totalMs);
            // The analysis completion trigger persisted the independent jobs atomically.
            // A permanent cron will recover them even if this best-effort wake is interrupted.
            await (supabaseAdmin as unknown as {rpc(n:string,a:object):PromiseLike<unknown>}).rpc("ds_identity_wake", {});
            summary.completed += 1;
            summary.processed += 1;
          } catch (error) {
            const message = safeError(error);
            const ocrKind = error instanceof OcrProviderError ? error.kind : null;
            // Clé absente, crédits ou autorisation : le ticket attend (rien n'a été réservé pour une clé absente).
            const isPaymentPause = ocrKind === "missing_key" || ocrKind === "payment" || ocrKind === "permission";
            const isRateLimit = ocrKind === "rate_limit";
            // Après un envoi, tout autre échec est définitif : la réservation couvrait cet unique appel.
            const isPermanent = error instanceof PermanentReceiptError
              || (ocrKind !== null && !isPaymentPause && !isRateLimit);
            const exhausted = job.attempts >= job.max_attempts || new Date(job.deadline_at) <= new Date();
            const nextStatus = isPaymentPause ? "queued" : isRateLimit || (!isPermanent && !exhausted) ? "retry" : "dead_letter";
            const pauseUntil = isRateLimit ? new Date(Date.now() + 60_000) : null;
            const backoffMs = Math.min(300_000, 2 ** Math.max(0, job.attempts - 1) * 5000) + Math.floor(Math.random() * 1000);
            const runAfter = pauseUntil ?? new Date(Date.now() + backoffMs);
            if (isPaymentPause || isRateLimit) {
              await supabaseAdmin.from("engine_controls").update({
                status: "paused",
                pause_reason: isPaymentPause ? "Crédits ou autorisation du fournisseur à restaurer" : "Limite temporaire du fournisseur",
                paused_until: pauseUntil?.toISOString() ?? null,
                consecutive_failures: (control?.consecutive_failures ?? 0) + 1,
                updated_at: new Date().toISOString(),
              }).eq("engine_key", "receipt_worker");
              summary.paused += 1;
            }
            if (analysisId) {
              await supabaseAdmin.from("receipt_analyses").update({ status: "failed", last_error: message, updated_at: new Date().toISOString() }).eq("id", analysisId);
            }
            await supabaseAdmin.from("receipts").update({ status: nextStatus === "dead_letter" ? "failed" : "analyzing" }).eq("id", receiptId);
            await supabaseAdmin.from("jobs").update({
              status: nextStatus,
              run_after: runAfter.toISOString(),
              last_error: message,
              next_action: nextStatus === "retry" ? "Nouvelle tentative planifiée" : nextStatus === "queued" ? "En attente de réactivation du moteur" : "Reprise manuelle nécessaire",
              lease_owner: null,
              lease_expires_at: null,
              updated_at: new Date().toISOString(),
            }).eq("id", job.id).eq("lease_owner", workerId);
            await record("processing.failed", "failed", { status: nextStatus, error: message }, Date.now() - jobStartedAt);
            if (nextStatus === "retry" || nextStatus === "queued") summary.retry += 1;
            else summary.deadLetter += 1;
            summary.processed += 1;
          }
        }
        await supabaseAdmin.from("engine_controls").update({ lease_owner: null, lease_expires_at: null, updated_at: new Date().toISOString() })
          .eq("engine_key", "receipt_worker").eq("lease_owner", workerId);
        return Response.json({ ...summary, status: summary.paused > 0 ? "paused" : summary.status, automation });
      },
    },
  },
});

// Relevé quotidien des prix en ligne (V1) : réserver en base AVANT l'appel payant, un seul passage chez le fournisseur,
// régler chaque réservation, puis évaluer les achats surveillés (toujours « à confirmer en magasin »).
import type { PolicyData } from "../policy-schema";
import {
  assessOnlineReading,
  planSkus,
  PriceProviderError,
  torontoDay,
  type OnlinePriceReading,
  type PriceProvider,
  type WatchForAssessment,
} from "./price-provider";

export type ReserveOutcome =
  | { status: "reserved"; id: string }
  | { status: "disabled" | "already_today" | "product_limit" | "budget_exhausted" };
export type WatchRow = WatchForAssessment & {
  watchId: string;
  userId: string;
  policy: PolicyData | null;
  opportunityStatus: string | null;
  opportunityPotentialCents: number | null;
};

/** Port de stockage (Supabase en production, faux en test). */
export interface PriceReadingStore {
  reserve(
    provider: string,
    sku: string,
    estimateCents: number,
    day: string,
  ): Promise<ReserveOutcome>;
  settle(
    reservationId: string,
    reportedCents: number | null,
    reading: (OnlinePriceReading & { merchantId: string }) | null,
  ): Promise<"read" | "failed" | "already_settled">;
  readingId(provider: string, sku: string, day: string): Promise<string | null>;
  activeWatches(merchantId: string, sku: string, day: string): Promise<WatchRow[]>;
  saveOpportunity(o: {
    watchId: string;
    userId: string;
    readingId: string;
    status: string;
    potentialCents: number;
    reasons: string[];
  }): Promise<"saved" | "kept">;
}

const STOP = new Set(["disabled", "budget_exhausted"]);
/** Statuts qu'un nouveau relevé ne remplace jamais (réclamation ou remboursement en cours chez le client). */
const LOCKED = new Set(["claim_in_progress", "refund_received", "rejected"]);

export async function runDailyPriceReading(
  store: PriceReadingStore,
  provider: PriceProvider,
  input: { merchantId: string; skus: readonly string[]; now?: Date },
) {
  const day = torontoDay(input.now ?? new Date());
  const plan = planSkus(input.skus);
  const summary = {
    day,
    planned: plan.skus.length,
    skippedOverLimit: plan.skippedOverLimit.length,
    reserved: 0,
    read: 0,
    failed: 0,
    alreadyToday: 0,
    productLimit: 0,
    stopped: null as string | null,
    opportunities: 0,
    rejected: [] as { sku: string | null; reason: string }[],
  };
  if (!plan.skus.length) return summary;
  const perSku = Math.ceil(provider.estimateCents(plan.skus.length) / plan.skus.length);
  const reserved: { sku: string; id: string }[] = [];
  for (const sku of plan.skus) {
    const r = await store.reserve(provider.key, sku, perSku, day);
    if (r.status === "reserved") reserved.push({ sku, id: r.id });
    else if (r.status === "already_today") summary.alreadyToday++;
    else if (r.status === "product_limit") summary.productLimit++;
    else if (STOP.has(r.status)) {
      summary.stopped = r.status;
      break;
    }
  }
  summary.reserved = reserved.length;
  if (!reserved.length) return summary;

  const maxCharge = perSku * reserved.length;
  let run: Awaited<ReturnType<PriceProvider["read"]>> | null = null;
  let failureCost: number | null = null;
  try {
    run = await provider.read(
      reserved.map((r) => r.sku),
      maxCharge,
    );
  } catch (e) {
    failureCost =
      typeof (e as { reportedCostCents?: unknown }).reportedCostCents === "number"
        ? (e as { reportedCostCents: number }).reportedCostCents
        : null;
    summary.stopped = e instanceof PriceProviderError ? `provider_${e.kind}` : "provider_error";
  }
  const totalReported = run ? run.reportedCostCents : failureCost;
  const share = totalReported == null ? null : Math.ceil(totalReported / reserved.length);
  for (const r of reserved) {
    const reading = run?.readings.find((x) => x.sku === r.sku) ?? null;
    const status = await store.settle(
      r.id,
      share,
      reading ? { ...reading, merchantId: input.merchantId } : null,
    );
    if (status === "read") summary.read++;
    else summary.failed++;
  }
  if (run) summary.rejected = run.rejected;

  // Évaluation : un relevé sert tous les achats surveillés du même SKU chez la même enseigne.
  for (const reading of run?.readings ?? []) {
    const readingId = await store.readingId(provider.key, reading.sku, day);
    if (!readingId) continue;
    for (const w of await store.activeWatches(input.merchantId, reading.sku, day)) {
      if (w.opportunityStatus && LOCKED.has(w.opportunityStatus)) continue;
      const a = assessOnlineReading(w.policy, w, reading, day);
      if (a.status !== "to_confirm") continue; // rien à signaler : pas de baisse, hors délai, Marketplace…
      if (
        w.opportunityPotentialCents != null &&
        w.opportunityPotentialCents >= a.potentialCents &&
        w.opportunityStatus === "to_confirm"
      )
        continue;
      if (
        (await store.saveOpportunity({
          watchId: w.watchId,
          userId: w.userId,
          readingId,
          status: a.status,
          potentialCents: a.potentialCents,
          reasons: a.reasons,
        })) === "saved"
      )
        summary.opportunities++;
    }
  }
  return summary;
}

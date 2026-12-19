import { paidPriceCollectionBlocked } from "./monitoring-safety";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import { externalSearchEnabled, priceQuery, storeNumber, type SearchProvider } from "./search-provider";
import { cloudSearchStore, collectOffer, collectPrice, dataForSeoProvider } from "./search-provider.server";
import { offerProviderFor } from "./bluecart.server";
import { verifyAndAssess } from "./price-verify.server";
import type { Evidence } from "./price-verify";

type Admin = SupabaseClient<Database>;
type AutomationDependencies = {
  provider?: SearchProvider;
  verify?: (admin: Admin, observationId: string, evidence: Evidence, now?: Date) => Promise<{ verified: boolean; assessed: number; claims?: number }>;
  now?: () => Date;
};

const evidenceSchema = z.object({
  gtin: z.string().nullable(), variant_key: z.string().nullable(), seller: z.string().nullable(),
  zone_key: z.string().nullable(), channel: z.string().nullable(), unit_price: z.number().nullable(),
  currency: z.string().nullable(), fetched_at: z.string().nullable(), available: z.boolean().nullable(),
  usage_rights: z.string().nullable(),
});

const emptyEvidence = (kind: string): Evidence => ({
  gtin: null, variant_key: null, seller: null, zone_key: null, channel: null, unit_price: null,
  currency: null, fetched_at: null, available: null, usage_rights: null, kind,
});

/** Seules les observations autorisées et confirmées peuvent entrer dans Price Verify.
 * Une preuve incomplète produit des contrôles échoués, jamais des valeurs supposées. */
export function verificationEvidence(o: {
  kind: string; usage_rights: string; identity_confirmed: boolean; unit_price: number; currency: string; evidence: unknown;
}): Evidence | null {
  if (o.kind === "paid" || !o.identity_confirmed || o.usage_rights !== "internal_use_and_mutualization") return null;
  const parsed = evidenceSchema.safeParse(o.evidence);
  if (!parsed.success || parsed.data.unit_price !== Number(o.unit_price) || parsed.data.currency !== o.currency) return emptyEvidence(o.kind);
  return { ...parsed.data, kind: o.kind };
}

/** Traite les observations autorisées pas encore vérifiées. La vérification, l'admissibilité
 * et la préparation des demandes restent dans leurs modules existants. */
export async function processAuthorizedObservations(admin: Admin, deps: AutomationDependencies = {}, batchSize = 10) {
  const summary = { examined: 0, verified: 0, rejected: 0, assessed: 0, claims: 0, failures: 0 };
  const { data: observations, error } = await admin.from("price_observations")
    .select("id,kind,usage_rights,identity_confirmed,unit_price,currency,evidence,price_verifications!left(id)")
    .eq("identity_confirmed", true).eq("usage_rights", "internal_use_and_mutualization")
    .neq("kind", "paid").is("price_verifications.id", null)
    .order("created_at", { ascending: true }).limit(batchSize);
  if (error) throw error;
  const verify = deps.verify ?? verifyAndAssess;
  for (const observation of observations ?? []) {
    const evidence = verificationEvidence(observation);
    if (!evidence) continue;
    summary.examined++;
    try {
      const result = await verify(admin, observation.id, evidence, deps.now?.() ?? new Date());
      if (result.verified) summary.verified++; else summary.rejected++;
      summary.assessed += result.assessed;
      summary.claims += "claims" in result ? Number(result.claims ?? 0) : 0;
    } catch {
      // Aucune vérification persistée en cas d'interruption : le prochain passage reprend la même observation.
      summary.failures++;
    }
  }
  return summary;
}

class PermanentCollectionError extends Error {}

/** Consomme les tâches price_collect existantes. Sans activation ET identifiants, aucune tâche
 * n'est prise et aucun fournisseur n'est construit : aucun appel externe n'est possible. */
export async function processPriceCollections(admin: Admin, env: Record<string, string | undefined>, deps: AutomationDependencies = {}, batchSize = 2) {
  const summary = { enabled: false, claimed: 0, completed: 0, retry: 0, deadLetter: 0, externalCalls: 0, failures: 0 };
  if (paidPriceCollectionBlocked(env)) return summary;
  if (!externalSearchEnabled(env) || !env["DATAFORSEO_LOGIN"] || !env["DATAFORSEO_PASSWORD"]) return summary;
  summary.enabled = true;
  const provider = deps.provider ?? dataForSeoProvider(env);
  const worker = crypto.randomUUID();
  const { data: jobs, error } = await admin.rpc("claim_price_jobs", { p_worker: worker, p_batch_size: batchSize, p_lease_seconds: 600 });
  if (error) throw error;
  const store = cloudSearchStore(admin);
  for (const job of jobs ?? []) {
    summary.claimed++;
    try {
      const metrics = z.object({
        context_id: z.string().uuid(), cycle: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        merchant_domain: z.string().min(1).max(253).nullable().optional(),
      }).parse(job.metrics);
      const { data: context, error: contextError } = await admin.from("price_contexts")
        .select("id,merchant_id,currency,is_complete,zone_key,products(gtin,name),merchants(name,official_domain)")
        .eq("id", metrics.context_id).single();
      if (contextError || !context) throw new PermanentCollectionError("Contexte de collecte introuvable");
      const product = context.products as { gtin: string; name: string | null } | null;
      const merchant = context.merchants as { name: string; official_domain: string | null } | null;
      const domain = merchant?.official_domain;
      if (!context.is_complete || !product?.gtin || !merchant || !domain || metrics.merchant_domain !== domain)
        throw new PermanentCollectionError("Contexte ou domaine officiel non configuré");
      // Fournisseur spécialisé de l'enseigne s'il est autorisé (éteint par défaut), sinon recherche générique.
      const offerProvider = offerProviderFor(domain, env);
      const result = offerProvider ? await collectOffer(offerProvider, store, {
        id: job.id, contextId: context.id, cycle: metrics.cycle, merchantId: context.merchant_id, currency: context.currency,
        gtin: product.gtin, requestedStore: storeNumber(context.zone_key),
      }, true) : await collectPrice(provider, store, {
        id: job.id, contextId: context.id, cycle: metrics.cycle, merchantId: context.merchant_id,
        merchantDomain: domain, currency: context.currency,
        query: priceQuery({ merchantName: merchant.name, productName: product.name ?? product.gtin, gtin: product.gtin }),
        gtin: product.gtin,
      }, true);
      if (!["reuse_success", "negative_cooldown", "sku_unconfirmed"].includes(result.outcome)) summary.externalCalls++;
      summary.completed++;
    } catch (cause) {
      const permanent = cause instanceof PermanentCollectionError || cause instanceof z.ZodError;
      const exhausted = job.attempts >= job.max_attempts || new Date(job.deadline_at) <= new Date();
      const status = permanent || exhausted ? "dead_letter" : "retry";
      const message = cause instanceof Error ? cause.message.slice(0, 500) : "Erreur de collecte inconnue";
      await admin.from("jobs").update({
        status, run_after: new Date(Date.now() + Math.min(300_000, 2 ** Math.max(0, job.attempts - 1) * 5000)).toISOString(),
        last_error: message, next_action: status === "retry" ? "Nouvelle tentative planifiée" : "Reprise manuelle nécessaire",
        lease_owner: null, lease_expires_at: null, updated_at: new Date().toISOString(),
      }).eq("id", job.id).eq("lease_owner", worker);
      if (status === "retry") summary.retry++; else summary.deadLetter++;
      summary.failures++;
    }
  }
  return summary;
}

/** Point d'orchestration unique appelé par le worker planifié existant. */
export async function processPriceAutomation(admin: Admin, env: Record<string, string | undefined>, deps: AutomationDependencies = {}) {
  const collections = await processPriceCollections(admin, env, deps);
  const observations = await processAuthorizedObservations(admin, deps);
  return { collections, observations };
}

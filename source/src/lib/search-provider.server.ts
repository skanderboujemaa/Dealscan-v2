import { legacyProviderPathBlocked } from "./pe23-worker";
import type { Offer, OfferProvider, SearchProvider, SerpItem } from "./search-provider";
import { hasPaidOperator, indicativePrice, offerLocation, sameUpc, searchKey, shouldSearch } from "./search-provider";

/** Adaptateur DataForSEO — Google Organic Standard (task_post priorité normale, profondeur 10). Remplaçable. */
export function dataForSeoProvider(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch, pollMs = 20_000, maxPolls = 25): SearchProvider {
  const auth = "Basic " + btoa(`${env["DATAFORSEO_LOGIN"]}:${env["DATAFORSEO_PASSWORD"]}`);
  const call = async (path: string, body?: unknown) => {
    const r = await fetchImpl(`https://api.dataforseo.com/v3/${path}`, { method: body ? "POST" : "GET", headers: { Authorization: auth, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!r.ok) throw new Error(`DataForSEO HTTP ${r.status}`);
    return r.json() as Promise<any>;
  };
  return {
    key: "dataforseo_google_organic_standard", costPerQueryUsd: 0.0006,
    async search(query) {
      if (hasPaidOperator(query)) throw new Error("Opérateur payant refusé");
      const t0 = Date.now();
      const post = await call("serp/google/organic/task_post", [{ keyword: query, location_code: 2124, language_code: "fr", depth: 10, priority: 1 }]);
      const id = post.tasks?.[0]?.id as string | undefined;
      if (!id) throw new Error("Tâche refusée");
      for (let i = 0; i < maxPolls; i++) {
        await new Promise((r) => setTimeout(r, pollMs));
        const got = await call(`serp/google/organic/task_get/regular/${id}`);
        const t = got.tasks?.[0];
        if (t?.status_code === 20000) {
          const items: SerpItem[] = (t.result?.[0]?.items ?? []).filter((x: any) => x.type === "organic" || x.url)
            .map((x: any) => ({ title: x.title ?? "", url: x.url ?? "", domain: x.domain ?? "", description: x.description ?? "" }));
          return { items, costUsd: Number(post.cost ?? 0), ms: Date.now() - t0 };
        }
      }
      throw new Error("Délai dépassé");
    },
  };
}

/** Ports vers les infrastructures existantes (product_source_lookups, price_observations, jobs, receipt_knowledge). */
export type SearchStore = {
  getLookup(source: string, key: string): Promise<{ found: boolean; fetchedAt: string; payload: unknown } | null>;
  saveLookup(source: string, key: string, found: boolean, payload: unknown): Promise<void>;
  learn(provider: string, purpose: string, outcome: Record<string, unknown>): Promise<void>;
  upsertObservation(o: { observationKey: string; contextId: string; merchantId: string; unitPrice: number; currency: string; observedOn: string; source: string; url: string }): Promise<void>;
  completeJob(jobId: string, metrics: Record<string, unknown>): Promise<void>;
  /** Enregistre une fiche fournisseur et recalcule les correspondances qu'elle prouve ou dément. */
  recordItem?(source: string, itemId: string, payload: Record<string, unknown> & { offer: Offer | null }): Promise<void>;
};

/** Traite une tâche price_collect bloquée : une collecte par contexte et par cycle, mémoire consultée d'abord. */
export async function collectPrice(provider: SearchProvider, store: SearchStore, job: { id: string; contextId: string; cycle: string; merchantId: string; merchantDomain: string; currency: string; query: string; gtin: string }, enabled: boolean) {
  if (legacyProviderPathBlocked() || !enabled) return { outcome: "disabled" as const };
  const key = searchKey("price", `${job.contextId}:${job.cycle}`);
  const prior = await store.getLookup(provider.key, key);
  const decision = shouldSearch(prior ? { found: prior.found, fetchedAt: prior.fetchedAt } : null);
  if (!decision.call) { await store.completeJob(job.id, { outcome: decision.reason, external_calls: 0 }); return { outcome: decision.reason }; }
  const res = await provider.search(job.query);
  const price = indicativePrice(res.items, job.merchantDomain, job.gtin);
  await store.saveLookup(provider.key, key, !!price, price);
  if (price) await store.upsertObservation({ observationKey: `${provider.key}:${job.contextId}:${job.cycle}`, contextId: job.contextId, merchantId: job.merchantId, unitPrice: price.unitPrice, currency: job.currency, observedOn: job.cycle, source: provider.key, url: price.url });
  const metrics = { outcome: price ? "indicative_price" : "not_found", external_calls: 1, cost_usd: res.costUsd, duration_ms: res.ms, results: res.items.length };
  await store.learn(provider.key, "price", metrics);
  await store.completeJob(job.id, metrics);
  return { outcome: metrics.outcome, price };
}

/** Collecte quotidienne par fiche structurée : correspondance confirmée réutilisée (aucune recherche), une lecture par contexte
 * et par cycle. La même lecture sert à revérifier l'identité : la fiche est rafraîchie et, si son code-barres ne concorde plus,
 * la correspondance et ce qui en dépend sont invalidés. Le relevé n'est attaché au contexte que si le magasin retourné est le
 * magasin demandé ; sinon le prix reste en mémoire, marqué « autre magasin ». Toujours « advertised », droits non validés. */
export async function collectOffer(provider: OfferProvider, store: SearchStore, job: { id: string; contextId: string; cycle: string; merchantId: string; currency: string; gtin: string; requestedStore: string | null }, enabled: boolean) {
  if (legacyProviderPathBlocked() || !enabled) return { outcome: "disabled" as const };
  const match = (await store.getLookup(provider.key, `match:${job.gtin}`))?.payload as { status?: string; item_id?: string | null } | null;
  const itemId = match?.status === "confirmed" ? match.item_id : null;
  if (!itemId) { await store.completeJob(job.id, { outcome: "sku_unconfirmed", external_calls: 0 }); return { outcome: "sku_unconfirmed" as const }; }
  const key = searchKey("price", `${job.contextId}:${job.cycle}`);
  const prior = await store.getLookup(provider.key, key);
  const decision = shouldSearch(prior ? { found: prior.found, fetchedAt: prior.fetchedAt } : null);
  if (!decision.call) { await store.completeJob(job.id, { outcome: decision.reason, external_calls: 0 }); return { outcome: decision.reason }; }
  const res = await provider.getProduct(itemId, { storeId: job.requestedStore });
  const offer = res.offer;
  const identity = sameUpc(offer?.upc, job.gtin);
  const location = offerLocation(job.requestedStore, offer?.returnedStore ?? null);
  const fiche = { offer, ...location, observed_at: new Date().toISOString() };
  if (store.recordItem) await store.recordItem(provider.key, itemId, fiche);
  else {
    await store.saveLookup(provider.key, `item:${itemId}`, !!offer, fiche);
    if (offer && !identity) await store.saveLookup(provider.key, `match:${job.gtin}`, false, { status: "invalidated", previous_item_id: itemId, returned_upc: offer.upc, reason: "provider_upc_changed" });
  }
  const usable = identity && offer?.price != null;
  await store.saveLookup(provider.key, key, usable, { ...fiche, upc_match: identity });
  const outcome = !offer ? "not_found" : !identity ? "identity_invalidated" : offer.price == null ? "no_price" : location.location_verified ? "indicative_price" : "price_other_store";
  if (outcome === "indicative_price") await store.upsertObservation({ observationKey: `${provider.key}:${job.contextId}:${job.cycle}`, contextId: job.contextId, merchantId: job.merchantId, unitPrice: offer!.price!, currency: job.currency, observedOn: job.cycle, source: provider.key, url: "" });
  const metrics = { outcome, external_calls: 1, credits: res.credits, duration_ms: res.ms };
  await store.learn(provider.key, "price", metrics);
  await store.completeJob(job.id, metrics);
  return { outcome };
}

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { identityEvidence, identityQuery } from "./search-provider";
import { recordItem } from "./provider-knowledge.server";

/** Identité inconnue, toutes enseignes : le code doit apparaître dans un résultat ; le statut final reste décidé par decideStatus. */
export async function searchIdentity(provider: SearchProvider, store: SearchStore, p: { gtin: string; receiptCode: string; description: string }, enabled: boolean) {
  if (legacyProviderPathBlocked() || !enabled) return { outcome: "disabled" as const };
  const key = searchKey("identity", p.gtin);
  const prior = await store.getLookup(provider.key, key);
  const d = shouldSearch(prior ? { found: prior.found, fetchedAt: prior.fetchedAt } : null);
  if (!d.call) return { outcome: d.reason, evidence: prior?.payload ?? null };
  const res = await provider.search(identityQuery(p));
  const ev = identityEvidence(res.items, [p.gtin.replace(/^0+/, ""), p.receiptCode]);
  await store.saveLookup(provider.key, key, ev.codeFound, ev);
  await store.learn(provider.key, "identity", { outcome: ev.codeFound ? "code_found" : "not_found", external_calls: 1, cost_usd: res.costUsd, duration_ms: res.ms });
  return { outcome: ev.codeFound ? "code_found" : "not_found", evidence: ev };
}

/** Branchement Cloud : tables existantes ; prix « advertised » avec droits non validés ⇒ aucun signal ni vérification. */
export function cloudSearchStore(admin: SupabaseClient<Database>): SearchStore {
  return {
    async getLookup(source, key) {
      const { data } = await admin.from("product_source_lookups").select("found,fetched_at,payload").eq("source", source).eq("gtin", key).maybeSingle();
      return data ? { found: data.found, fetchedAt: data.fetched_at, payload: data.payload } : null;
    },
    async saveLookup(source, key, found, payload) {
      await admin.from("product_source_lookups").upsert({ source, gtin: key, found, fetched_at: new Date().toISOString(), license: "rights_not_validated", payload: (payload ?? null) as Json }, { onConflict: "source,gtin" });
    },
    async learn(provider, purpose, outcome) {
      await admin.from("receipt_knowledge").insert({ knowledge_type: "search_method", scope_key: `${provider}:${purpose}:${Date.now()}`, content: outcome as NonNullable<Json>, validation_status: "observed" });
    },
    async upsertObservation(o) {
      await admin.from("price_observations").upsert({ observation_key: o.observationKey, price_context_id: o.contextId, merchant_id: o.merchantId, kind: "advertised", source: o.source,
        reliability: "indicative", license: "rights_not_validated", usage_rights: "not_validated", identity_confirmed: true, observed_on: o.observedOn, unit_price: o.unitPrice, currency: o.currency }, { onConflict: "observation_key" });
    },
    async recordItem(source, itemId, payload) { await recordItem(admin, source, itemId, payload); },
    async completeJob(id, metrics) {
      await admin.from("jobs").update({ status: "completed", completed_at: new Date().toISOString(), next_action: null, last_error: null, lease_owner: null, lease_expires_at: null, metrics: metrics as NonNullable<Json>, updated_at: new Date().toISOString() }).eq("id", id);
    },
  };
}

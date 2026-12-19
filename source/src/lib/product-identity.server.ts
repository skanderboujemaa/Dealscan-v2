import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { recordReceiptPrices } from "./price-database.server";
import { learnAbbreviations, mergeMeaning, transformForHypothesis, type AbbreviationEntry } from "./product-knowledge";
import { classifyReceiptCode, decideStatus, isNegativeExpired, priceContextKey, groupQuantityEvidence, shouldReexamineAlias, exactCatalogGtin, textEvidence, type IdentificationStatus } from "./product-identity";

import { allUuidPages, chunks } from "./x1-pagination";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Admin = SupabaseClient<Database>;

// Bases ouvertes Open*Facts : licence ODbL (usage commercial permis, attribution et partage à l'identique de la base dérivée).
export const OPEN_SOURCES = [
  { key: "open_food_facts", host: "https://world.openfoodfacts.org" },
  { key: "open_beauty_facts", host: "https://world.openbeautyfacts.org" },
  { key: "open_products_facts", host: "https://world.openproductsfacts.org" },
] as const;
const LICENSE = "ODbL-1.0 (Open Food Facts contributors)";
const FIELDS = "code,product_name,product_name_fr,product_name_en,generic_name_fr,brands,quantity,categories";

type OffProduct = { code: string; product_name?: string; product_name_fr?: string; product_name_en?: string; generic_name_fr?: string; brands?: string; quantity?: string; categories?: string };

export async function identifyReceiptProducts(admin: Admin, receiptId: string, fetchImpl: typeof fetch = fetch, options: {localOnly?: boolean; openLookups?: boolean; reference?: string; analysisId?: string; queueFenced?: boolean; deferLearning?: boolean} = {}) {
  // Bases ouvertes gratuites (ODbL) : permises hors mode local, ou en mode local avec leur interrupteur propre. Jamais un fournisseur marchand.
  const lookupsAllowed = !options.localOnly || options.openLookups === true;
  const started = Date.now();
  const m = { codes: 0, lines: 0, aliasReused: 0, aliasConflicts: 0, catalogCodeRejected: 0, cacheHits: 0, externalLookups: 0, aiCalls: 0, confirmed: 0, candidate: 0, notIdentified: 0, contextsShared: 0 };
  const { data: receipt, error } = await admin.from("receipts").select("id,user_id,merchant_id,currency,duplicate_status").eq("id", receiptId).single();
  if (error || !receipt) throw new Error("Ticket introuvable");
  // Un doublon certain s'arrête ici: ni identification, ni observation, ni surveillance.
  if (receipt.duplicate_status === "certain") return { skipped: "duplicate", metrics: m };
  if (!receipt.merchant_id) return { skipped: "merchant_unknown", metrics: m };
  // Zone = magasin imprimé sur le ticket (déjà extrait, sans nouvelle lecture).
  const { data: an, error: analysisError } = await admin.from("receipt_analyses").select("id,extracted").eq("receipt_id", receiptId).eq("is_current", true).maybeSingle();
  if (analysisError || !an || (options.analysisId && an.id !== options.analysisId)) throw new Error("Current analysis unavailable");
  const storeNo = (an?.extracted as { merchant?: { storeNumber?: string | null } } | null)?.merchant?.storeNumber;
  const zoneKey = storeNo ? `store:${storeNo}` : undefined;
  const items = await allUuidPages((after) => {
    const q = admin.from("receipt_items").select("id,raw_description,merchant_reference,upc,ean")
      .eq("receipt_id", receiptId).eq("analysis_id", an.id).eq("line_kind", "product").order("id").limit(200);
    return after ? q.gt("id", after) : q;
  });
  const lines = (items ?? []).filter((i) => (i.merchant_reference || i.upc || i.ean) && (!options.reference || (i.upc || i.ean || i.merchant_reference)!.replace(/\s/g, "") === options.reference));
  m.lines = lines.length;
  const byCode = new Map<string, typeof lines>();
  for (const l of lines) {
    const code = (l.upc || l.ean || l.merchant_reference)!.replace(/\s/g, "");
    const group = byCode.get(code);
    if (group) group.push(l); else byCode.set(code, [l]);
  }
  m.codes = byCode.size;

  async function lookup(source: (typeof OPEN_SOURCES)[number], gtin: string): Promise<OffProduct | null> {
    const { data: cached, error: cacheError } = await admin.from("product_source_lookups").select("found,payload,fetched_at").eq("source", source.key).eq("gtin", gtin).maybeSingle();
    if (cacheError) throw cacheError;
    if (cached && (cached.found || !isNegativeExpired(cached.fetched_at))) { m.cacheHits++; return cached.found ? (cached.payload as unknown as OffProduct) : null; }
    if (!lookupsAllowed) return null;
    m.externalLookups++;
    let res: Response | null = null;
    // Respect des limites publiques Open*Facts : appels espacés, attente sur 429, jamais de contournement.
    for (let attempt = 0; attempt < (options.reference ? 1 : 3); attempt++) {
      await sleep(700);
      res = await fetchImpl(`${source.host}/api/v2/product/${gtin}.json?fields=${FIELDS}`, { headers: { "User-Agent": "DealScan/0.1 (product-identity)" }, signal: AbortSignal.timeout(4000), redirect: "manual" });
      if (res.status !== 429) break;
      if (options.reference) throw new Error("Open catalog rate limited");
      await sleep(Math.min(Number(res.headers.get("retry-after")) * 1000 || 15000, 60000));
    }
    if (!res) throw new Error(`${source.key} indisponible`);
    if (!res.ok && res.status !== 404) throw new Error(`${source.key} HTTP ${res.status}`);
    const body = (await res.json()) as { status?: number; product?: OffProduct };
    if (res.ok && body.status !== 0 && body.status !== 1) throw new Error("Invalid open catalog response");
    const found = body.status === 1 && !!body.product;
    const { error: saveLookupError } = await admin.from("product_source_lookups").upsert({ source: source.key, gtin, found, fetched_at: new Date().toISOString(), license: LICENSE, payload: found ? (body.product as unknown as NonNullable<Json>) : null }, { onConflict: "source,gtin" });
    if (saveLookupError) throw saveLookupError;
    return found ? body.product! : null;
  }

  for (const [code, group] of byCode) {
    const descriptions = [...new Set(group.map((g) => g.raw_description))];
    const cls = classifyReceiptCode(code);
    const { data: alias, error: aliasError } = await admin.from("product_aliases").select("*").eq("merchant_id", receipt.merchant_id).eq("receipt_code", cls.aliasKey).maybeSingle();
    if (aliasError) throw aliasError;
    let aliasRow = alias;
    // Les décisions non confirmées sont réexaminées après expiration, sauf les poids variables (aucune source universelle).
    let lookupsRecorded = 1;
    if (alias && alias.status !== "confirmed" && lookupsAllowed && cls.gtinCandidates.length) {
      const { count, error: countError } = await admin.from("product_source_lookups").select("id", { count: "exact", head: true }).in("source", OPEN_SOURCES.map((s) => s.key)).in("gtin", cls.gtinCandidates);
      if (options.queueFenced && countError) throw countError;
      lookupsRecorded = count ?? 0;
    }
    const stale = alias && shouldReexamineAlias({ status: alias.status, kind: cls.kind, expired: isNegativeExpired(alias.updated_at), lookupsRecorded, lookupsAllowed });
    if (alias && !stale) {
      m.aliasReused++;
      const { error: reuseError } = await admin.from("product_aliases").update({ times_reused: alias.times_reused + 1, last_used_at: new Date().toISOString() }).eq("id", alias.id);
      if (options.queueFenced && reuseError) throw reuseError;
    } else {
      let status: IdentificationStatus = "not_identified";
      let evidence: Record<string, unknown> = { codeKind: cls.kind, triedGtins: cls.gtinCandidates };
      let productId: string | null = null; let gtin: string | null = null; let sourceKey: string | null = null;
      if (cls.kind === "variable_weight") evidence["reason"] = "Code à poids variable attribué en magasin : aucune fiche universelle.";
      else if (cls.kind === "unrecognized") evidence["reason"] = "Format de code non reconnu.";
      else {
        // Bibliothèque DealScan d'abord, indépendamment de l'enseigne d'achat (identité universelle par GTIN).
        const libResult = cls.gtinCandidates.length ? await admin.from("products").select("gtin,data,source").in("gtin", cls.gtinCandidates) : {data: [], error: null};
        if (options.queueFenced && libResult.error) throw libResult.error;
        const lib = libResult.data ?? [];
        const order = [...cls.gtinCandidates].sort((a, b) => Number(!lib.some((x) => x.gtin === a)) - Number(!lib.some((x) => x.gtin === b)));
        outer: for (const g of order) for (const s of OPEN_SOURCES) {
          const known = lib.find((x) => x.gtin === g && x.source === s.key);
          if (known) m.cacheHits++;
          const p = known ? (known.data as unknown as OffProduct) : await lookup(s, g);
          if (!p) continue;
          if (!exactCatalogGtin(g, p.code)) { m.catalogCodeRejected++; continue; }
          const texts = [p.product_name, p.product_name_fr, p.product_name_en, p.generic_name_fr, p.brands];
          const ev = textEvidence(descriptions.join(" "), texts);
          const qty = groupQuantityEvidence(descriptions, p.quantity);
          status = decideStatus(true, ev.matched, qty);
          gtin = g; sourceKey = s.key;
          evidence = { ...evidence, gtin: g, source: s.key, sourceUrl: `${s.host}/product/${g}`, matchedTokens: ev.matched, quantityMatch: qty,
            reason: status === "confirmed" ? "Code-barres trouvé et désignation du ticket concordante." : "Code-barres trouvé, mais désignation, format ou marque insuffisamment corroborés." };
          if (status === "confirmed") {
            const { data: prod, error: productError } = await admin.from("products").upsert({
              gtin: g, name: p.product_name_fr || p.product_name || null, brand: p.brands ?? null, quantity_label: p.quantity ?? null,
              categories: p.categories ?? null, origin: "external_odbl", source: s.key, source_url: `${s.host}/product/${g}`, license: LICENSE, data: p as unknown as NonNullable<Json>,
            }, { onConflict: "gtin", ignoreDuplicates: options.queueFenced === true }).select("id").maybeSingle();
            if (productError) throw new Error("Product not persisted");
            // Two merchants can discover the same GTIN. Do not overwrite the shared row on a queue retry.
            if (prod) productId = prod.id;
            else if (options.queueFenced) {
              const {data: existing, error: existingError} = await admin.from("products").select("id").eq("gtin", g).single();
              if (existingError || !existing) throw new Error("Product not persisted");
              productId = existing.id;
            } else throw new Error("Product not persisted");
            if (!options.deferLearning) await learnMerchantKnowledge(admin, receipt.merchant_id, descriptions.join(" "), texts, cls.gtinCandidates.indexOf(g), `alias:${cls.aliasKey}`, options.queueFenced === true);
          }
          break outer;
        }
        if (!sourceKey) evidence["reason"] = "Aucune fiche dans les bases ouvertes consultées (référence interne possible).";
      }
      // Marqueurs d'apprentissage : compté une fois ; une correspondance qui perd sa confirmation déclenche le retrait de ce qu'elle avait appris.
      if (status === "confirmed" && !options.deferLearning) evidence["learned"] = true;
      else if (alias?.status === "confirmed") evidence["relearn"] = true;
      const { data: saved, error: aliasSaveError } = await admin.from("product_aliases").upsert({
        merchant_id: receipt.merchant_id, receipt_code: cls.aliasKey, code_kind: cls.kind, gtin, product_id: productId,
        status, descriptions: [...new Set([...(alias?.descriptions ?? []), ...descriptions])], evidence: evidence as NonNullable<Json>, source: sourceKey,
        version: (alias?.version ?? 0) + 1, updated_at: new Date().toISOString(),
      }, { onConflict: "merchant_id,receipt_code" }).select("*").single();
      if (aliasSaveError) throw aliasSaveError;
      aliasRow = saved;
      // Nouvelle connaissance : toutes les lignes déjà reliées à cette correspondance (tous utilisateurs) sont mises à jour.
      if (saved && alias && saved.status !== alias.status) {
        const {error: propagateError} = await admin.from("receipt_items").update({ identification_status: saved.status, product_id: saved.status === "confirmed" ? saved.product_id : null, identification: saved.evidence as NonNullable<Json> }).eq("product_alias_id", saved.id);
        if (options.queueFenced && propagateError) throw propagateError;
      }
    }
    if (!aliasRow) throw new Error("Alias not persisted");
    // Reuse historical identity only when the current receipt does not contradict the catalog size.
    // Do not invalidate the global alias or other users' receipts because of one ambiguous OCR group.
    let st = aliasRow.status as IdentificationStatus;
    let lineEvidence: Json = aliasRow.evidence as NonNullable<Json>;
    if (st === "confirmed") {
      const { data: catalog, error: catalogError } = aliasRow.product_id
        ? await admin.from("products").select("quantity_label").eq("id", aliasRow.product_id).maybeSingle()
        : { data: null, error: null };
      if (catalogError) throw catalogError;
      if (!catalog || groupQuantityEvidence(descriptions, catalog.quantity_label) === false) {
        st = "candidate";
        m.aliasConflicts++;
        lineEvidence = { reason: catalog ? "receipt_catalog_size_conflict" : "catalog_product_missing", previousAliasStatus: aliasRow.status };
      }
    }
    let contextId: string | null = null;
    if (st === "confirmed" && aliasRow.product_id) {
      const ctx = priceContextKey({ merchantId: receipt.merchant_id, productId: aliasRow.product_id, country: "CA", currency: receipt.currency, ...(zoneKey ? { zoneKey } : {}) });
      const { data: existing, error: contextReadError } = await admin.from("price_contexts").select("id").eq("context_key", ctx.key).maybeSingle();
      if (options.queueFenced && contextReadError) throw contextReadError;
      if (existing) { contextId = existing.id; m.contextsShared++; }
      else {
        const { data: c, error: contextWriteError } = await admin.from("price_contexts").upsert({ context_key: ctx.key, merchant_id: ctx.merchantId, product_id: ctx.productId, variant_key: ctx.variantKey, country: ctx.country, currency: ctx.currency, seller: ctx.seller, zone_key: ctx.zoneKey, channel: ctx.channel, is_complete: ctx.isComplete }, {onConflict: "context_key", ignoreDuplicates: true}).select("id").maybeSingle();
        if (options.queueFenced && contextWriteError) throw contextWriteError;
        contextId = c?.id ?? null;
        if (options.queueFenced && !contextId) {
          const {data: found, error: foundError} = await admin.from("price_contexts").select("id").eq("context_key", ctx.key).single();
          if (foundError || !found) throw new Error("Price context not persisted");
          contextId = found.id;
        }
      }
    }
    m[st === "confirmed" ? "confirmed" : st === "candidate" ? "candidate" : "notIdentified"] += group.length;
    for (const ids of chunks(group.map((g) => g.id))) {
    const { error: lineError } = await admin.from("receipt_items").update({
      product_alias_id: aliasRow.id, product_id: st === "confirmed" ? aliasRow.product_id : null, price_context_id: contextId,
      identification_status: st, identification: lineEvidence,
    }).in("id", ids);
    if (lineError) throw lineError;
    }
  }
  const prices = await recordReceiptPrices(admin, receiptId, {skipLegacyRadar: options.localOnly === true, itemIds: lines.map(l => l.id)});
  if (options.reference) return { metrics: { ...m, prices, durationMs: Date.now() - started } };
  const metrics = { ...m, prices, durationMs: Date.now() - started };
  const { data: job } = await admin.from("jobs").insert({
    kind: "product_identification", receipt_id: receiptId, user_id: receipt.user_id, status: "completed", checkpoint: "completed",
    attempts: 1, started_at: new Date(started).toISOString(), completed_at: new Date().toISOString(), metrics: metrics as NonNullable<Json>,
    idempotency_key: `product_identification:${receiptId}:${started}`,
  }).select("id").single();
  if (job) await admin.from("job_events").insert({ job_id: job.id, receipt_id: receiptId, user_id: receipt.user_id, event: "product.identified", checkpoint: "completed", details: metrics as NonNullable<Json>, duration_ms: metrics.durationMs });
  return { metrics };
}

/** Apprentissage propre à l'enseigne (abréviations, transformation du code) depuis une correspondance confirmée ; jamais une règle universelle. */
async function learnMerchantKnowledge(admin: Admin, merchantId: string, description: string, texts: (string | undefined)[], hypothesis: number, provenance: string, strict = false) {
  const now = new Date().toISOString();
  for (const l of learnAbbreviations(description, texts, "product_name", provenance)) {
    const scope = `${merchantId}:${l.abbr}`;
    const { data: k, error: readError } = await admin.from("receipt_knowledge").select("id,content,times_reused").eq("knowledge_type", "abbreviation").eq("scope_key", scope).maybeSingle();
    if (strict && readError) throw readError;
    const content = mergeMeaning((k?.content as unknown as AbbreviationEntry) ?? null, l.abbr, merchantId, l) as unknown as NonNullable<Json>;
    const write = k ? await admin.from("receipt_knowledge").update({ content, times_reused: k.times_reused + 1, updated_at: now }).eq("id", k.id) : await admin.from("receipt_knowledge").insert({ knowledge_type: "abbreviation", scope_key: scope, content, validation_status: "observed" });
    if (strict && write.error) throw write.error;
  }
  const t = transformForHypothesis(hypothesis);
  const { data: k, error: profileReadError } = await admin.from("receipt_knowledge").select("id,content").eq("knowledge_type", "receipt_code_profile").eq("scope_key", merchantId).maybeSingle();
  if (strict && profileReadError) throw profileReadError;
  const counts = { ...((k?.content as Record<string, number> | null) ?? {}) };
  counts[t] = (counts[t] ?? 0) + 1;
  const writeProfile = k ? await admin.from("receipt_knowledge").update({ content: counts, updated_at: now }).eq("id", k.id) : await admin.from("receipt_knowledge").insert({ knowledge_type: "receipt_code_profile", scope_key: merchantId, content: counts, validation_status: "observed" });
  if (strict && writeProfile.error) throw writeProfile.error;
}

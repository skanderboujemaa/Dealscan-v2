// Mémoire évolutive des fournisseurs, commune à tous : dans product_source_lookups, par source,
//   item:<référence fournisseur>  = fiche lue (fait daté, indépendant de tout produit)
//   search:<requête>              = résultats d'une recherche
//   match:<code-barres produit>   = correspondance, conclusion recalculée à partir des fiches, jamais figée
// Aucune fonction d'ici ne fait d'appel externe.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { type Offer, type Validity } from "./search-provider";
import { knowledgeGtinVariants, sameKnowledgeGtin, readKnowledgeCursor, cursorFilter, uniqueFreshItem } from "./x1-intelligence";
import { allUuidPages } from "./x1-pagination";

type Admin = SupabaseClient<Database>;
const LICENSE = "rights_not_validated";

/** Écritures possibles d'un même code-barres (UPC-A, EAN-13, GTIN-14). */
export function upcVariants(code: string) {
  return knowledgeGtinVariants(code);
}

/** Durées de validité réglables sans code (engine_controls.knowledge_validity) ; valeurs par défaut sinon. */
export async function loadValidity(admin: Admin): Promise<Validity> {
  const { data } = await admin.from("engine_controls").select("details").eq("engine_key", "knowledge_validity").maybeSingle();
  return (data?.details ?? {}) as Validity;
}

export async function upsertMatch(admin: Admin, source: string, gtin: string, patch: Record<string, unknown>, found?: boolean) {
  const key = `match:${gtin}`;
  const { data: prior, error: priorError } = await admin.from("product_source_lookups").select("found,payload").eq("source", source).eq("gtin", key).maybeSingle();
  if (priorError) throw priorError;
  const before = (prior?.payload ?? {}) as Record<string, unknown>;
  const search_keys = [...new Set([...((before["search_keys"] as string[] | undefined) ?? []), ...((patch["search_keys"] as string[] | undefined) ?? [])])];
  const now = new Date().toISOString();
  const { error } = await admin.from("product_source_lookups").upsert({ source, gtin: key, found: found ?? prior?.found ?? false, fetched_at: now, license: LICENSE,
    payload: { status: "unresolved", ...before, ...patch, search_keys, evaluated_at: now } as Json }, { onConflict: "source,gtin" });
  if (error) throw error;
}

/** Une identité confirmée devenue incorrecte : la correspondance est retirée et ce qui en dépendait est suspendu
 * (prix indicatifs de cette source, opportunités). Le Wallet n'est jamais touché. Tout est tracé dans audit_log. */
export async function invalidateMatch(admin: Admin, source: string, gtin: string, d: { itemId: string; returnedUpc: string | null; reason: string }) {
  await upsertMatch(admin, source, gtin, { status: "invalidated", item_id: null, previous_item_id: d.itemId, returned_upc: d.returnedUpc, reason: d.reason, invalidated_at: new Date().toISOString() }, false);
  let observations = 0; let signals = 0;
  const { data: products } = await admin.from("products").select("id").in("gtin", upcVariants(gtin));
  const { data: contexts } = products?.length ? await admin.from("price_contexts").select("id").in("product_id", products.map((p) => p.id)) : { data: [] };
  if (contexts?.length) {
    const { data: obs } = await admin.from("price_observations").update({ identity_confirmed: false }).eq("source", source).neq("kind", "paid")
      .in("price_context_id", contexts.map((c) => c.id)).select("id");
    observations = obs?.length ?? 0;
    if (obs?.length) {
      const { data: sig } = await admin.from("price_signals").update({ status: "suspended_identity" }).in("observation_id", obs.map((o) => o.id)).select("id");
      signals = sig?.length ?? 0;
    }
  }
  await admin.from("audit_log").insert({ action: "knowledge_invalidated", entity: "provider_match", entity_id: `${source}:${gtin}`, details: { ...d, observations, signals } as Json });
  return { observations, signals };
}

/** Enregistre une fiche fournisseur puis ne recalcule que les correspondances qu'elle touche :
 * celles qui reposaient sur elle (invalidées si son code-barres ne concorde plus) et les produits qu'elle prouve. */
export async function recordItem(admin: Admin, source: string, itemId: string, payload: Record<string, unknown> & { offer: Offer | null }) {
  const now = new Date().toISOString();
  if (payload.offer && (payload.offer.itemId !== itemId || !knowledgeGtinVariants(payload.offer.upc).length)) {
    // Preserve the accounting envelope, but do not promote a malformed response to reusable evidence.
    payload = { ...payload, offer: null, identity_rejection: "malformed_or_wrong_item" };
  }
  const found = !!payload.offer;
  const { error } = await admin.from("product_source_lookups").upsert({ source, gtin: `item:${itemId}`, found, fetched_at: now, license: LICENSE, payload: payload as unknown as Json }, { onConflict: "source,gtin" });
  if (error) throw error;
  const out = { confirmed: [] as string[], invalidated: [] as string[] };
  if (!found) return out; // fiche indisponible ≠ identité fausse : rien n'est invalidé
  const upc = payload.offer?.upc ?? null;
  const dependents = await allUuidPages(after => {
    const q = admin.from("product_source_lookups").select("id,gtin").eq("source", source).like("gtin", "match:%").eq("payload->>item_id", itemId).order("id").limit(200);
    return after ? q.gt("id", after) : q;
  });
  for (const d of dependents ?? []) {
    const gtin = d.gtin.slice(6);
    if (!sameKnowledgeGtin(upc, gtin)) { await invalidateMatch(admin, source, gtin, { itemId, returnedUpc: upc, reason: "provider_upc_changed" }); out.invalidated.push(gtin); }
  }
  if (upc) {
    const { data: products, error: productError } = await admin.from("products").select("gtin").in("gtin", upcVariants(upc));
    if (productError) throw productError;
    for (const p of products ?? []) {
      await upsertMatch(admin, source, p.gtin, { status: "confirmed", item_id: itemId, upc, confirmed_at: now, reason: null }, true);
      out.confirmed.push(p.gtin);
    }
  }
  return out;
}

/** Réévaluation déclenchée par le changement : seules les identités modifiées depuis le dernier passage sont comparées
 * aux fiches déjà en mémoire. Un code-barres corrigé retrouve ainsi sa fiche sans nouvelle recherche ni nouvel appel. */
export async function reevaluateChangedIdentities(admin: Admin, sources: string[], limit = 50) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error("invalid_knowledge_page_size");
  // Per-source checkpoint; old timestamp-only checkpoints intentionally not reused.
  let examined = 0, confirmed = 0;
  for (const source of [...new Set(sources)]) {
    const state = { source: "knowledge_engine", gtin: `state:reevaluation:x1:${source}` };
    const { data: st, error: stateError } = await admin.from("product_source_lookups").select("payload").eq("source", state.source).eq("gtin", state.gtin).maybeSingle();
    if (stateError) throw stateError;
    const cursor = readKnowledgeCursor(st?.payload);
    if (st && !cursor) throw new Error("invalid_knowledge_cursor");
    const q = admin.from("product_aliases").select("id,gtin,updated_at").not("gtin", "is", null).eq("status", "confirmed").order("updated_at").order("id").limit(limit);
    const { data: aliases, error } = await (cursor ? q.or(cursorFilter(cursor)) : q);
    if (error) throw error;
    if (!aliases?.length) continue;
    const gtins = [...new Set(aliases.map(a => a.gtin!).filter(g => knowledgeGtinVariants(g).length > 0))];
    for (const gtin of gtins) {
      const { data: match, error: matchError } = await admin.from("product_source_lookups").select("payload").eq("source", source).eq("gtin", `match:${gtin}`).maybeSingle();
      if (matchError) throw matchError;
      const status = (match?.payload as {status?: string} | null)?.status;
      if (status === "confirmed" || status === "invalidated") continue;
      const items = await allUuidPages(after => {
        const lookup = admin.from("product_source_lookups").select("id,gtin,fetched_at,payload").eq("source", source).like("gtin", "item:%").eq("found", true).in("payload->offer->>upc", knowledgeGtinVariants(gtin)).order("id").limit(200);
        return after ? lookup.gt("id", after) : lookup;
      });
      const item = uniqueFreshItem(items, gtin, Date.now(), 30);
      if (!item) continue;
      await upsertMatch(admin, source, gtin, { status: "confirmed", item_id: item.gtin.slice(5), upc: (item.payload as { offer: { upc: string } }).offer.upc, confirmed_at: item.fetched_at, reason: "reevaluation" }, true);
      confirmed++;
    }
    const last = aliases[aliases.length - 1]!;
    const next = readKnowledgeCursor(last);
    if (!next) throw new Error("invalid_knowledge_cursor_from_db");
    const {error: saveError} = await admin.from("product_source_lookups").upsert({ ...state, found: true, fetched_at: new Date().toISOString(), license: "internal", payload: next }, { onConflict: "source,gtin" });
    if (saveError) throw saveError;
    examined += aliases.length;
  }
  return { examined, confirmed };
}

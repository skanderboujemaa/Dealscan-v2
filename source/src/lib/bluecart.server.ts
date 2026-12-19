import { legacyProviderPathBlocked } from "./pe23-worker";
import { paidPriceCollectionBlocked } from "./monitoring-safety";
// Adaptateur BlueCart (walmart.ca) derrière OfferProvider + pilote isolé et plafonné.
// Droits commerciaux non confirmés : rien n'est écrit dans products, product_aliases, price_observations ni le Wallet.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/integrations/supabase/types";
import { callsOf, coveredBy, creditGate, creditsOf, isFresh, searchHint, nextPilotStep, pilotGate, offerLocation, refreshWindowStart, sameUpc, storeNumber, type Offer, type OfferCandidate, type OfferProvider, type PilotRow, type PilotTarget } from "./search-provider";
import { scopeOf, servesStore, type ScopeConfig } from "./price-mutualization";
import { classifyReceiptCode } from "./product-identity";
import { loadValidity, recordItem, upsertMatch } from "./provider-knowledge.server";
import { cloudSearchStore } from "./search-provider.server";

type Admin = SupabaseClient<Database>;
export const BLUECART_KEY = "bluecart_walmart_ca";
export const SCAVIO_KEY = "scavio_walmart_ca";
/** Un pilote par fournisseur, même moteur : source, plafonds (engine_controls.<budgetKey>.details) et particularités.
 * localized : la fiche exige un magasin et son code postal (details.default_store, details.postal_codes) ;
 * webFirst : produit sans désignation cherché d'abord sur le web par son code-barres ; seedFrom : fiches confirmées d'autres sources lues en premier. */
export type PilotProfile = { key: string; budgetKey: string; envKey: string; maxRequests: number; dailyMax: number; maxCredits?: number;
  provider: (env: Record<string, string | undefined>) => OfferProvider; localized?: boolean; webFirst?: boolean; seedFrom?: string[]; cost?: (kind: "search" | "product") => number };
/** Plafond par défaut ; le plafond en vigueur se règle sans code dans engine_controls.bluecart_budget (details.max_requests). */
export const BLUECART_PILOT_MAX_REQUESTS = 14;
/** Plafond quotidien par défaut ; réglable dans engine_controls.bluecart_budget (details.daily_max). */
export const BLUECART_DAILY_MAX_REQUESTS = 20;
export type PricePoint = { at: string; price: number; was_price: number | null; promotion: string | null; store: string | null };

/** Collecte quotidienne Price Watch / Radar : préparée, éteinte tant que les droits et la provenance ne sont pas validés. */
export function offerProviderFor(domain: string, env: Record<string, string | undefined>): OfferProvider | null {
  return domain === "walmart.ca" && env["DEALSCAN_BLUECART_COLLECTION_ENABLED"] === "true" && env["BLUECART_API_KEY"] ? blueCartProvider(env) : null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

/** La recherche directe par GTIN a échoué au Canada : seuls search_term et item_id sont utilisés.
 * Constats du 12 déc. 2026 sur walmart.ca : customer_zipcode est refusé, store_id n'est accepté que pour une fiche et n'est pas appliqué
 * (le magasin réellement servi est renvoyé dans location_info), les filtres de prix de la recherche sont ignorés.
 * Le prix lu est donc toujours le prix en ligne du magasin retourné, jamais un prix d'étagère. */
export function blueCartProvider(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): OfferProvider {
  const apiKey = env["BLUECART_API_KEY"] ?? "";
  const call = async (params: Record<string, string>) => {
    const t0 = Date.now();
    const qs = new URLSearchParams({ api_key: apiKey, walmart_domain: "walmart.ca", ...params });
    let r: Response;
    try { r = await fetchImpl(`https://api.bluecartapi.com/request?${qs}`, { signal: AbortSignal.timeout(25_000) }); }
    catch { throw new Error("BlueCart injoignable ou délai dépassé"); }
    if (!r.ok) throw new Error(`BlueCart HTTP ${r.status}`);
    const json = (await r.json()) as Record<string, any>;
    return { json, ms: Date.now() - t0, credits: num(json["request_info"]?.credits_used_this_request) ?? 1 };
  };
  return {
    key: BLUECART_KEY, merchantDomain: "walmart.ca",
    async balance() {
      const r = await fetchImpl(`https://api.bluecartapi.com/account?api_key=${apiKey}`, { signal: AbortSignal.timeout(8000) });
      return r.ok ? num(((await r.json()) as Record<string, any>)["account_info"]?.credits_remaining) : null;
    },
    async searchProducts(term) {
      const { json, ms, credits } = await call({ type: "search", search_term: term });
      const candidates: OfferCandidate[] = ((json["search_results"] ?? []) as any[]).map((r) => {
        const p = r?.product ?? r ?? {};
        return { itemId: str(p.item_id) ?? "", productId: str(p.product_id), title: str(p.title) ?? "", price: num(r?.offers?.primary?.price) ?? num(p.price) };
      }).filter((c) => c.itemId).slice(0, 40);
      return { candidates, credits, ms };
    },
    async getProduct(itemId, opts) {
      const { json, ms, credits } = await call({ type: "product", item_id: itemId, ...(opts?.storeId ? { store_id: opts.storeId } : {}) });
      const p = json["product"] as Record<string, any> | undefined;
      const b = (p?.["buybox_winner"] ?? json["buybox_winner"] ?? {}) as Record<string, any>;
      const loc = (json["location_info"] ?? json["request_metadata"]?.location ?? {}) as Record<string, any>;
      const offer: Offer | null = p ? {
        itemId: str(p["item_id"]) ?? itemId, productId: str(p["product_id"]), upc: str(p["upc"]), title: str(p["title"]), brand: str(p["brand"]),
        price: num(b["price"]), wasPrice: num(b["was_price"]),
        promotion: b["rollback"] === true ? "Rollback" : b["clearance"] === true ? "Clearance" : b["reduced"] === true ? "Reduced" : str(b["price_flag"]),
        inStock: typeof b["availability"]?.in_stock === "boolean" ? b["availability"].in_stock : null,
        seller: str(b["seller"]?.name), currency: str(b["currency"]), channel: "online",
        returnedStore: str(loc["store_id"]) ?? str(loc["store"]?.id), returnedLocation: str(loc["city"]) ?? str(loc["name"]) ?? str(loc["store"]?.name),
      } : null;
      // Champs bruts conservés pour ne perdre ni la promotion ni la localisation réellement retournée.
      return { offer, credits, ms, raw: { billing_credits_known: num(json["request_info"]?.credits_used_this_request) !== null, buybox_winner: b, location_info: json["location_info"] ?? null } };
    },
  };
}

export const BLUECART_PROFILE: PilotProfile = { key: BLUECART_KEY, budgetKey: "bluecart_budget", envKey: "BLUECART_API_KEY",
  maxRequests: BLUECART_PILOT_MAX_REQUESTS, dailyMax: BLUECART_DAILY_MAX_REQUESTS, provider: (env) => blueCartProvider(env), seedFrom: [SCAVIO_KEY] };

const STATUSES = ["confirmed", "candidate", "not_identified"];
/** Bases de codes-barres gratuites : leur désignation oriente la recherche, elle ne confirme jamais. */
export const UPCITEMDB_KEY = "upcitemdb";
const NAME_SOURCES = [UPCITEMDB_KEY, "open_food_facts", "open_beauty_facts", "open_products_facts"];
type NamePayload = { title?: string; brand?: string; product_name?: string; product_name_fr?: string; product_name_en?: string; brands?: string } | null;
async function pilotState(admin: Admin, profile: PilotProfile, queueRefresh = false) {
  const { data: rows, error } = await admin.from("product_source_lookups").select("gtin,found,payload,fetched_at").eq("source", profile.key);
  if (error) throw error;
  const { data: aliases, error: aliasError } = await admin.from("product_aliases")
    .select("id,gtin,receipt_code,status,product_id,created_at,descriptions,products(name,brand,quantity_label),merchants!inner(official_domain)")
    .eq("merchants.official_domain", "walmart.ca").in("status", STATUSES).order("created_at", { ascending: false });
  if (aliasError) throw aliasError;
  const list = aliases ?? [];
  const productIds = list.map((a) => a.product_id).filter((v): v is string => !!v);
  const allGtins = [...new Set(list.map((a) => a.gtin ?? classifyReceiptCode(a.receipt_code).gtinCandidates[0] ?? null).filter((v): v is string => !!v))];
  const today = new Date().toISOString().slice(0, 10);
  const [{ data: contexts }, { data: paid }, validity, { data: watched }, { data: budget }, { data: printed }, { data: seeds }, { data: named }] = await Promise.all([
    admin.from("price_contexts").select("product_id,zone_key").in("product_id", productIds).like("zone_key", "store:%"),
    admin.from("price_observations").select("product_alias_id,unit_price").eq("kind", "paid").in("product_alias_id", list.map((a) => a.id)),
    loadValidity(admin),
    // File de résolution : seuls les produits encore dans leur période de surveillance justifient une requête.
    admin.from("price_watches").select("product_alias_id,receipt_items!price_watches_receipt_item_id_fkey!inner(line_kind)").neq("receipt_items.line_kind", "fee").eq("status", "watching").gte("watch_until", today).in("product_alias_id", list.map((a) => a.id)),
    admin.from("engine_controls").select("details,status").eq("engine_key", profile.budgetKey).maybeSingle(),
    admin.from("receipt_items").select("product_alias_id,raw_description").in("product_alias_id", list.map((a) => a.id)),
    profile.seedFrom?.length ? admin.from("product_source_lookups").select("gtin,payload,fetched_at").in("source", profile.seedFrom).or("gtin.like.item:%,gtin.like.search:%").eq("found", true).limit(1000) : Promise.resolve({ data: [] as { gtin: string; payload: Json; fetched_at: string }[] }),
    admin.from("product_source_lookups").select("source,gtin,payload").in("source", NAME_SOURCES).eq("found", true).in("gtin", allGtins.length ? allGtins : ["-"]),
  ]);
  const active = new Set((watched ?? []).map((w) => w.product_alias_id));
  const limits = (budget?.details ?? null) as { max_requests?: number; daily_max?: number; refresh_after?: string; max_credits?: number; concurrency?: number; balance?: { credits?: number; checked_at?: string }; default_store?: string; postal_codes?: Record<string, string> } | null;
  const limit = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) && v != null && Number(v) >= 0 ? Number(v) : fallback);
  // Solde réel connu : il remplace les anciens plafonds du pilote (le plafond quotidien reste un garde-fou). Sans solde relevé, les plafonds s'appliquent.
  const balanceAt = Date.parse(limits?.balance?.checked_at ?? "");
  const balance = !limits?.balance ? undefined : typeof limits.balance.credits === "number" && Date.now() - balanceAt < 86_400_000 ? limits.balance.credits : null;
  const maxRequests = balance === undefined ? limit(limits?.max_requests, profile.maxRequests) : Number.POSITIVE_INFINITY;
  const dailyMax = limit(limits?.daily_max, profile.dailyMax);
  const maxCredits = balance !== undefined || (profile.maxCredits == null && limits?.max_credits == null) ? null : limit(limits?.max_credits, profile.maxCredits ?? 0);
  const postalOf = (store: string | null) => (store ? limits?.postal_codes?.[store] ?? null : null);
  const window = refreshWindowStart();
  // Relance manuelle : engine_controls.bluecart_budget.details.refresh_after avance la relecture des prix, toujours sous les plafonds.
  const asked = Date.parse(limits?.refresh_after ?? "");
  const forced = Number.isFinite(asked) && asked <= Date.now() ? asked : 0;
  const dayKey = `budget:${window.toISOString().slice(0, 10)}`;
  const usedToday = Number((rows?.find((r) => r.gtin === dayKey)?.payload as { calls?: number } | null)?.calls ?? 0);
  const refreshBefore = Math.max(window.getTime(), forced);
  // Prix localisés déjà relevés par une autre source : ils évitent ici toute lecture du même produit pour le même magasin.
  const local = (seeds ?? []).filter((s) => s.gtin.startsWith("item:")).map((s) => { const p = s.payload as { offer?: Offer | null; location_verified?: boolean } | null;
    return { upc: p?.offer?.upc, store: p?.offer?.returnedStore, price: p?.offer?.price, verified: p?.location_verified === true, fetchedAt: s.fetched_at }; });
  const seen = new Set<string>();
  const targets: PilotTarget[] = [];
  // Produits déjà identifiés d'abord, puis les candidats, puis les non identifiés (code-barres déduit de la référence imprimée).
  for (const status of STATUSES) for (const a of list) {
    const product = a.products as unknown as { name: string | null; brand: string | null; quantity_label: string | null } | null;
    const gtin = a.gtin ?? classifyReceiptCode(a.receipt_code).gtinCandidates[0] ?? null;
    if (a.status !== status || !gtin || seen.has(gtin) || !active.has(a.id)) continue;
    seen.add(gtin);
    const price = paid?.find((o) => o.product_alias_id === a.id)?.unit_price;
    // Magasin de l'achat ; si le produit est suivi dans plusieurs magasins, celui que ce fournisseur sait localiser est relevé.
    const own = (contexts ?? []).filter((c) => c.product_id === a.product_id).map((c) => storeNumber(c.zone_key)).filter((v): v is string => !!v);
    const store = (profile.localized ? own.find((v) => postalOf(v)) : undefined) ?? own[0] ?? limits?.default_store ?? null;
    if (profile.localized && !postalOf(store)) continue; // sans magasin ni code postal, aucune fiche localisée possible
    const code = gtin.replace(/^0(?=\d{12}$)/, "");
    const names = product?.name ? [] : [...new Set(NAME_SOURCES.flatMap((source) => (named ?? []).filter((n) => n.source === source && n.gtin === gtin).map((n) => {
      const p = n.payload as NamePayload;
      return (p?.title ?? [p?.brands, p?.product_name_en || p?.product_name || p?.product_name_fr].filter(Boolean).join(" ")).trim();
    })).filter(Boolean))];
    targets.push({ gtin, receiptCode: a.receipt_code, status, brand: product?.brand ?? null, name: product?.name ?? null, quantityLabel: product?.quantity_label ?? null,
      exactTerm: product?.name ? null : profile.webFirst ? `web ${code}` : code, ...(profile.webFirst ? { moreTerms: [`web upc ${code}`] } : {}),
      // Réponses déjà obtenues pour ce produit auprès d'un autre fournisseur : réutilisées sans nouvel appel.
      knownCandidates: (seeds ?? []).filter((s) => s.gtin.startsWith("search:") && (s.payload as { requested_for_gtin?: string } | null)?.requested_for_gtin === gtin).flatMap((s) => (s.payload as { candidates?: OfferCandidate[] }).candidates ?? []), description: profile.webFirst ? null : printed?.find((i) => i.product_alias_id === a.id)?.raw_description ?? null,
      ...(names.length ? { dbNames: names, hints: [...new Set(names.map(searchHint).filter(Boolean))].slice(0, 2) } : {}),
      paidPrice: price == null ? null : Number(price), store, covered: coveredBy(local, gtin, store, refreshBefore), label: printed?.find((i) => i.product_alias_id === a.id)?.raw_description ?? null });
  }
  const pilotRows: PilotRow[] = (rows ?? []).map((r) => ({ key: r.gtin, found: r.found, payload: r.payload, fetchedAt: r.fetched_at }));
  // Connaissance réutilisée sans appel : une fiche déjà confirmée par code-barres chez un autre fournisseur est lue en premier ici.
  for (const target of targets) {
    const seed = (seeds ?? []).find((s) => s.gtin.startsWith("item:") && sameUpc((s.payload as { offer?: Offer | null } | null)?.offer?.upc, target.gtin));
    const own = pilotRows.find((r) => r.key === `match:${target.gtin}`);
    const before = (own?.payload ?? {}) as { pinned_item_id?: string };
    if (!seed || before.pinned_item_id) continue;
    if (own) own.payload = { ...before, pinned_item_id: seed.gtin.slice(5) }; else pilotRows.push({ key: `match:${target.gtin}`, found: false, payload: { pinned_item_id: seed.gtin.slice(5) } });
  }
  // Réserve : une actualisation quotidienne complète des produits déjà identifiés chez ce fournisseur.
  const identified = targets.filter((t) => pilotRows.some((r) => r.key.startsWith("item:") && r.found && sameUpc((r.payload as { offer?: Offer | null } | null)?.offer?.upc, t.gtin))).length;
  const reserve = identified * (profile.cost?.("product") ?? 1);
  return { targets, concurrency: limit(limits?.concurrency, 1), balance, balanceStale: !(Date.now() - balanceAt < 6 * 3_600_000), reserve, identified, maxCredits, creditsUsed: creditsOf(pilotRows), postalOf, rows: pilotRows, used: pilotRows.reduce((n, r) => n + callsOf(r), 0), max: maxRequests, dayKey, usedToday, dailyMax,
    step: budget?.status === "paused" ? null : nextPilotStep(targets, pilotRows, maxRequests, { validity, refreshBefore: queueRefresh ? null : new Date(refreshBefore).toISOString(), dailyLeft: dailyMax - usedToday,
      foreignUpc: Object.fromEntries((seeds ?? []).filter((s) => s.gtin.startsWith("item:")).map((s) => [s.gtin.slice(5), (s.payload as { offer?: Offer | null } | null)?.offer?.upc ?? null])) }) };
}

/** Lecture seule : y a-t-il une requête utile à faire ? Sans clé, rien n'est tenté. */
export async function blueCartPilotPending(admin: Admin, env: Record<string, string | undefined>, profile: PilotProfile = BLUECART_PROFILE, queueRefresh = false) {
  if (legacyProviderPathBlocked() || paidPriceCollectionBlocked(env)) return { pending: false, status: "disabled" as const, used: 0 };
  if (!env[profile.envKey]) return { pending: false, status: "no_key" as const, used: 0 };
  const { used, step, rows, maxCredits, creditsUsed, balance, balanceStale, reserve, concurrency } = await pilotState(admin, profile, queueRefresh);
  const cost = step ? profile.cost?.(step.kind) ?? 1 : 0;
  const busy = step ? pilotGate(rows, cost, maxCredits, Date.now(), concurrency) : "ok";
  const credit = step && balance !== undefined ? creditGate(step, cost, balance, reserve) : "ok";
  // Solde insuffisant mais relevé il y a longtemps : une exécution le relève à nouveau (appel gratuit) avant de conclure.
  const gate = busy !== "ok" ? busy : credit !== "ok" && !balanceStale ? credit : "ok";
  return { pending: !!step && gate === "ok", status: !step ? ("done" as const) : gate === "ok" ? ("pending" as const) : gate, used, credits: creditsUsed, balance: balance ?? null, reserve };
}

/** Une seule requête BlueCart par appel. La ligne est réservée AVANT l'appel : le plafond ne peut pas être dépassé.
 * Une connaissance périmée est reprise sur sa propre ligne (compteur d'appels incrémenté), jamais dupliquée. */
export async function runBlueCartPilotStep(admin: Admin, env: Record<string, string | undefined>, deps: { provider?: OfferProvider; /** Actualisation quotidienne confiée à la file : ce passage ne fait que de l'identification. */ queueRefresh?: boolean } = {}, profile: PilotProfile = BLUECART_PROFILE) {
  if (legacyProviderPathBlocked() || paidPriceCollectionBlocked(env)) return { status: "disabled" as const };
  if (!env[profile.envKey] && !deps.provider) return { status: "no_key" as const };
  const provider = deps.provider ?? profile.provider(env);
  await syncBalance(admin, profile, provider);
  const { rows, used, step, dayKey, usedToday, maxCredits, postalOf, balance, reserve, concurrency } = await pilotState(admin, profile, deps.queueRefresh === true);
  if (!step) return { status: "done" as const, used };
  const cost = profile.cost?.(step.kind) ?? 1;
  const gate = pilotGate(rows, cost, maxCredits, Date.now(), concurrency);
  if (gate !== "ok") return { status: gate, used };
  const credit = balance === undefined ? "ok" : creditGate(step, cost, balance, reserve);
  if (credit !== "ok") return { status: credit, used };
  const spentBefore = Number((rows.find((r) => r.key === step.key)?.payload as { credits_total?: number } | null)?.credits_total ?? 0);
  const prior = rows.find((r) => r.key === step.key);
  const calls = (prior ? callsOf(prior) : 0) + 1;
  const refresh = step.kind === "product" && step.selection === "refresh";
  const startedAt = new Date().toISOString();
  // Actualisation : la fiche en mémoire est conservée telle quelle pendant l'appel ; seule la tentative est notée.
  const reservation = refresh ? { payload: { ...(prior?.payload as Record<string, unknown>), calls, credits_total: spentBefore + cost, refresh_attempt_at: startedAt } as Json }
    : { found: false, fetched_at: startedAt, payload: { state: "reserved", calls, credits_total: spentBefore + cost } };
  const reserved = step.retryOf
    ? await admin.from("product_source_lookups").update(reservation).eq("source", profile.key).eq("gtin", step.key).eq("fetched_at", step.retryOf.fetchedAt ?? "").select("id")
    : await admin.from("product_source_lookups").insert({ source: profile.key, gtin: step.key, license: "rights_not_validated", found: false, fetched_at: startedAt, payload: { state: "reserved", calls, credits_total: spentBefore + cost } }).select("id");
  if (reserved.error || !reserved.data?.length) return { status: "reservation_refused" as const, used };
  // Compteur du jour : sert au plafond quotidien, ne compte pas comme une requête.
  await admin.from("product_source_lookups").upsert({ source: profile.key, gtin: dayKey, found: true, fetched_at: startedAt, license: "internal", payload: { calls: usedToday + 1 } }, { onConflict: "source,gtin" });
  // Actualisation sans nouvelle fiche : la tentative est close tout de suite, pour ne pas retenir les relevés suivants.
  const closeAttempt = async () => { if (refresh) await admin.from("product_source_lookups").update({ payload: { ...(reservation.payload as Record<string, unknown>), refresh_done_at: new Date().toISOString() } as Json }).eq("source", profile.key).eq("gtin", step.key); };
  const base = { pilot: true, calls, requested_for_gtin: step.target.gtin, receipt_code: step.target.receiptCode };
  let metrics: Record<string, unknown>;
  try {
    if (step.kind === "search") {
      const web = step.term.startsWith("web ") && provider.webSearch ? await provider.webSearch(step.term.slice(4), step.target.label) : null;
      const res = web ?? await provider.searchProducts(step.term);
      const found = res.candidates.length > 0 || (web?.hints.length ?? 0) > 0;
      await admin.from("product_source_lookups").update({ found, fetched_at: new Date().toISOString(), payload: { ...base, term: step.term, candidates: res.candidates, credits: res.credits, credits_total: spentBefore + res.credits, duration_ms: res.ms, ...(web ? { hints: web.hints, evidence: web.evidence ?? null } : {}) } as Json })
        .eq("source", profile.key).eq("gtin", step.key);
      await upsertMatch(admin, profile.key, step.target.gtin, { search_keys: [step.key], ...(web?.hints.length ? { hint_terms: web.hints } : {}) });
      metrics = { outcome: found ? "candidates_found" : "not_found", method: web ? "web_barcode" : "search_term", external_calls: 1, credits: res.credits, duration_ms: res.ms, results: res.candidates.length };
    } else {
      const res = await provider.getProduct(step.itemId, { storeId: step.target.store, postalCode: postalOf(step.target.store) });
      const match = sameUpc(res.offer?.upc, step.target.gtin);
      const before = (prior?.payload ?? null) as { offer?: Offer | null; price_history?: PricePoint[]; price_changed_at?: string } | null;
      const previous = before?.offer?.price ?? null;
      const history = before?.price_history ?? (previous != null ? [{ at: prior?.fetchedAt ?? startedAt, price: previous, was_price: before?.offer?.wasPrice ?? null, promotion: before?.offer?.promotion ?? null, store: before?.offer?.returnedStore ?? null }] : []);
      const observedAt = new Date().toISOString();
      const changed = previous != null && res.offer?.price != null && res.offer.price !== previous;
      if (res.offer?.price != null) history.push({ at: observedAt, price: res.offer.price, was_price: res.offer.wasPrice, promotion: res.offer.promotion, store: res.offer.returnedStore });
      // La fiche est enregistrée pour elle-même ; les correspondances qu'elle prouve ou dément sont recalculées aussitôt.
      // Une actualisation sans fiche (page indisponible) ne remplace jamais la dernière fiche connue.
      if (res.offer || !refresh) await recordItem(admin, profile.key, step.itemId, { ...base, offer: res.offer, selection: step.selection, score: step.score,
        ...offerLocation(step.target.store, res.offer?.returnedStore ?? null), price_channel: "online", observed_at: observedAt, credits: res.credits, credits_total: spentBefore + res.credits, duration_ms: res.ms, raw: res.raw,
        price_history: history.slice(-60), previous_price: changed ? previous : null, ...(changed ? { price_changed_at: observedAt } : before?.price_changed_at ? { price_changed_at: before.price_changed_at } : {}) });
      if (!res.offer) await closeAttempt();
      const outcome = !res.offer ? "not_found" : !match ? (refresh ? "identity_invalidated" : "upc_mismatch") : !refresh ? "upc_confirmed" : changed ? "price_changed" : "price_unchanged";
      metrics = { outcome, selection_error: !match && !!res.offer && !refresh, selection: step.selection, score: step.score,
        method: "item_id", external_calls: 1, credits: res.credits, duration_ms: res.ms, ...(changed ? { previous_price: previous, price: res.offer?.price } : {}) };
    }
  } catch (cause) {
    // Clé refusée : ce n'est pas un échec du produit. La réservation est retirée et le pilote se met en pause jusqu'à correction de la clé.
    if (cause instanceof Error && /HTTP 40[13]\b/.test(cause.message)) {
      if (!step.retryOf) await admin.from("product_source_lookups").delete().eq("source", profile.key).eq("gtin", step.key);
      await admin.from("engine_controls").update({ status: "paused", pause_reason: "Clé du fournisseur refusée", updated_at: new Date().toISOString() }).eq("engine_key", profile.budgetKey);
      return { status: "key_refused" as const, used };
    }
    if (!refresh) await admin.from("product_source_lookups").update({ found: false, fetched_at: new Date().toISOString(),
      payload: { ...base, state: "failed", credits_total: spentBefore + cost, error: cause instanceof Error ? cause.message.slice(0, 200) : "Erreur inconnue" } as Json }).eq("source", profile.key).eq("gtin", step.key);
    await closeAttempt();
    metrics = { outcome: "failed", method: step.kind === "search" ? "search_term" : "item_id", external_calls: 1 };
  }
  await syncBalance(admin, profile, provider, typeof metrics["credits"] === "number" ? metrics["credits"] : null);
  await cloudSearchStore(admin).learn(profile.key, step.kind === "search" ? "identity" : "price", { ...metrics, pilot: true });
  return { status: "called" as const, kind: step.kind, outcome: metrics["outcome"], used: used + 1 };
}

/** Relevé de prix réussi d'une fiche déjà connue : la fiche et son historique sont mis à jour pour le magasin qu'elle porte déjà.
 * Un relevé d'un autre magasin ne l'écrase jamais (il reste sur sa tâche de relevé). Les correspondances sont recalculées par recordItem. */
export async function recordPriceRefresh(admin: Admin, source: string, itemId: string, res: { offer: Offer | null; credits: number; ms: number; raw?: unknown }, ctx: { gtin: string; store: string | null }) {
  if (!res.offer) return "not_found";
  const { data: prior } = await admin.from("product_source_lookups").select("payload,fetched_at").eq("source", source).eq("gtin", `item:${itemId}`).maybeSingle();
  const before = (prior?.payload ?? null) as ({ offer?: Offer | null; price_history?: PricePoint[]; price_changed_at?: string; calls?: number; credits_total?: number } & Record<string, unknown>) | null;
  const held = before?.offer?.returnedStore ?? null;
  if (prior && held && res.offer.returnedStore && !servesStore("local", held, res.offer.returnedStore)) return "price_read";
  const previous = before?.offer?.price ?? null;
  const observedAt = new Date().toISOString();
  const history = before?.price_history ?? (previous != null ? [{ at: prior?.fetched_at ?? observedAt, price: previous, was_price: before?.offer?.wasPrice ?? null, promotion: before?.offer?.promotion ?? null, store: held }] : []);
  const changed = previous != null && res.offer.price != null && res.offer.price !== previous;
  if (res.offer.price != null) history.push({ at: observedAt, price: res.offer.price, was_price: res.offer.wasPrice, promotion: res.offer.promotion, store: res.offer.returnedStore });
  const { refresh_attempt_at: _a, refresh_done_at: _d, state: _s, ...kept } = (before ?? {}) as Record<string, unknown>;
  await recordItem(admin, source, itemId, { ...kept, pilot: true, requested_for_gtin: ctx.gtin, offer: res.offer, selection: "refresh", ...offerLocation(ctx.store, res.offer.returnedStore ?? null), price_channel: "online", observed_at: observedAt,
    calls: Number(before?.calls ?? 0) + 1, credits: res.credits, credits_total: Number(before?.credits_total ?? 0) + res.credits, duration_ms: res.ms, raw: res.raw ?? null,
    price_history: history.slice(-60), previous_price: changed ? previous : null, ...(changed ? { price_changed_at: observedAt } : before?.price_changed_at ? { price_changed_at: before.price_changed_at } : {}) });
  return !sameUpc(res.offer.upc, ctx.gtin) ? "identity_invalidated" : changed ? "price_changed" : "price_unchanged";
}

const LEASE_SOURCE = "offer_pilot";
/** Une exécution par créneau autorisé : la ligne `lease:<n>` est créée de façon atomique (clé unique), expire seule après 150 s et est rendue en fin de passage. */
export async function acquireOfferLease(admin: Admin, slots = 1) {
  await admin.from("product_source_lookups").delete().eq("source", LEASE_SOURCE).lt("fetched_at", new Date(Date.now() - 200_000).toISOString());
  for (let n = 0; n < Math.max(1, slots); n++) {
    const { data } = await admin.from("product_source_lookups").insert({ source: LEASE_SOURCE, gtin: `lease:${n}`, license: "internal", found: true, fetched_at: new Date().toISOString(), payload: {} }).select("gtin");
    if (data?.length) return `lease:${n}`;
  }
  return null;
}
export async function releaseOfferLease(admin: Admin, lease: string) {
  await admin.from("product_source_lookups").delete().eq("source", LEASE_SOURCE).eq("gtin", lease);
}

/** Relevés enchaînés dans une même exécution : les fournisseurs sont pris dans l'ordre (source localisée d'abord) ; après chaque relevé, on repart du premier.
 * Arrêt dès qu'aucun n'a de requête utile, qu'un autre appel est en cours, ou que le temps alloué est écoulé. */
export async function runOfferPass(providers: { key: string; step: () => Promise<{ status: string }> }[], opts: { budgetMs?: number; maxSteps?: number; now?: () => number } = {}) {
  const now = opts.now ?? Date.now; const started = now();
  const calls: Record<string, number> = {}; const last: Record<string, string> = {};
  let total = 0; let stop = "done";
  loop: while (true) {
    if (total >= (opts.maxSteps ?? 25)) { stop = "max_steps"; break; }
    if (now() - started >= (opts.budgetMs ?? 75_000)) { stop = "time_budget"; break; }
    for (const p of providers) {
      const r = await p.step().catch(() => ({ status: "failed" }));
      last[p.key] = r.status;
      if (r.status === "called") { calls[p.key] = (calls[p.key] ?? 0) + 1; total++; continue loop; }
      if (r.status === "busy" || r.status === "reservation_refused") { stop = r.status; break loop; }
    }
    break;
  }
  return { calls, total, last, stop, ms: now() - started };
}

/** Solde réel relevé chez le fournisseur (appel gratuit), au plus toutes les 30 minutes ; après une requête, le coût réel en est déduit
 * (coût inconnu : nouveau relevé à la prochaine exécution). Sans ligne de budget ou sans relevé possible, rien ne change. */
export async function syncBalance(admin: Admin, profile: PilotProfile, provider: OfferProvider, spent?: number | null) {
  if (!provider.balance) return;
  const { data } = await admin.from("engine_controls").select("details").eq("engine_key", profile.budgetKey).maybeSingle();
  if (!data) return;
  const details = (data.details ?? {}) as Record<string, unknown>;
  const known = details["balance"] as { credits?: number; checked_at?: string } | undefined;
  let next: { credits: number; checked_at: string } | null = null;
  if (spent !== undefined) next = spent != null && typeof known?.credits === "number" && known.checked_at ? { credits: Math.max(0, known.credits - spent), checked_at: known.checked_at } : null;
  if (!next && (spent !== undefined || !(Date.now() - Date.parse(known?.checked_at ?? "") < 30 * 60_000))) {
    const credits = await provider.balance().catch(() => null);
    if (credits != null) next = { credits, checked_at: new Date().toISOString() };
  }
  if (next) await admin.from("engine_controls").update({ details: { ...details, balance: next } as NonNullable<Json>, updated_at: new Date().toISOString() }).eq("engine_key", profile.budgetKey);
}

/** Désignations des bases de codes-barres gratuites pour les produits encore sans nom : deux consultations au plus par exécution,
 * une seule par code tant que la réponse fait foi. Résultat conservé à part (recherche seulement, jamais redistribué). */
export async function lookupFreeBarcodeNames(admin: Admin, fetchImpl: typeof fetch = fetch, max = 2) {
  const { targets } = await pilotState(admin, BLUECART_PROFILE);
  const wanted = targets.filter((t) => t.exactTerm).map((t) => t.gtin);
  if (!wanted.length) return { status: "done" as const, looked: 0 };
  const { data: have } = await admin.from("product_source_lookups").select("gtin,found,fetched_at").eq("source", UPCITEMDB_KEY).in("gtin", wanted);
  const todo = wanted.filter((g) => { const r = have?.find((h) => h.gtin === g); return !r || (!r.found && !isFresh("search_miss", r.fetched_at)); }).slice(0, max);
  let looked = 0;
  for (const gtin of todo) {
    const res = await fetchImpl(`https://api.upcitemdb.com/prod/trial/lookup?upc=${gtin.replace(/^0(?=\d{12}$)/, "")}`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!res?.ok) continue; // quota gratuit atteint ou service indisponible : nouvelle tentative à une prochaine exécution
    const item = ((await res.json().catch(() => null)) as { items?: Record<string, unknown>[] } | null)?.items?.[0];
    const title = str(item?.["title"]);
    await admin.from("product_source_lookups").upsert({ source: UPCITEMDB_KEY, gtin, found: !!title, fetched_at: new Date().toISOString(), license: "UPCitemdb (offre gratuite) : recherche seulement, non redistribué",
      payload: title ? { title, brand: str(item?.["brand"]), model: str(item?.["model"]) } : { title: null } }, { onConflict: "source,gtin" });
    looked++;
  }
  return { status: "looked" as const, looked };
}

/** Prix en ligne relevés (environnement isolé) pour des produits donnés : lecture seule, aucun appel externe.
 * Ce prix est celui du site pour le magasin réellement servi ; il n'entre ni dans les prix vérifiés ni dans le Wallet. */
/** Sources de prix en ligne par enseigne : chaque nouveau fournisseur s'ajoute ici, le reste du parcours est commun. */
export const ONLINE_PRICE_SOURCES: Record<string, { site: string; budgetKey: string; readCost: number; productUrl: (itemId: string) => string }> = {
  [SCAVIO_KEY]: { site: "walmart.ca", budgetKey: "scavio_budget", readCost: 2, productUrl: (id) => `https://www.walmart.ca/fr/ip/${id}` },
  [BLUECART_KEY]: { site: "walmart.ca", budgetKey: "bluecart_budget", readCost: 1, productUrl: (id) => `https://www.walmart.ca/fr/ip/${id}` },
};

/** Magasin de chaque ticket : numéro imprimé porté par un contexte de prix du même ticket ; inconnu sinon. */
export async function receiptStores(admin: Admin, receiptIds: string[]) {
  const ids = [...new Set(receiptIds)];
  if (!ids.length) return new Map<string, string>();
  const { data } = await admin.from("price_watches").select("receipt_id,price_contexts(zone_key)").in("receipt_id", ids).not("price_context_id", "is", null).limit(5000);
  const out = new Map<string, string>();
  for (const w of data ?? []) { const store = storeNumber((w.price_contexts as { zone_key: string } | null)?.zone_key); if (store && !out.has(w.receipt_id)) out.set(w.receipt_id, store); }
  return out;
}

/** Prix en ligne relevés, résolus par contexte : priceFor(code-barres, magasin de l'achat). Un relevé n'est « local » que pour le magasin
 * qu'il concerne (ou pour toute l'enseigne si son prix national est confirmé dans engine_controls.pricing_scope) ; un relevé d'un autre
 * magasin reste un prix en ligne indicatif et ne compte jamais comme actualisation du prix local. Aucun appel externe. */
export async function onlinePricesFor(admin: Admin) {
  const [{ data: items }, { data: control }, { data: tasks }] = await Promise.all([
    admin.from("product_source_lookups").select("source,gtin,fetched_at,payload").in("source", Object.keys(ONLINE_PRICE_SOURCES)).like("gtin", "item:%").eq("found", true).limit(1000),
    admin.from("engine_controls").select("details").eq("engine_key", "pricing_scope").maybeSingle(),
    admin.from("price_collection_tasks").select("provider,gtin,item_id,store,status,outcome,result,completed_at,updated_at").gte("cycle", new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10)).in("status", ["done", "failed", "uncertain"]).neq("outcome", "already_read").order("updated_at", { ascending: false }).limit(2000),
  ]);
  const config = (control?.details ?? null) as ScopeConfig;
  const held = new Set((items ?? []).map((r) => `${r.source}|${r.gtin}|${Number((r.payload as { offer?: Offer | null } | null)?.offer?.returnedStore)}`));
  // Relevés de la file pour un magasin que la fiche du produit ne porte pas : ils comptent comme des relevés à part entière.
  const extra = (tasks ?? []).flatMap((t) => {
    const offer = (t.result as { offer?: Offer | null } | null)?.offer;
    return t.status === "done" && offer && t.completed_at && !held.has(`${t.provider}|item:${t.item_id}|${Number(offer.returnedStore)}`) ? [{ source: t.provider, gtin: `item:${t.item_id}`, fetched_at: t.completed_at, payload: { offer } as unknown as Json }] : [];
  });
  const all = [...(items ?? []), ...extra];
  const failures = (tasks ?? []).filter((t) => t.status !== "done" || !(t.result as { offer?: Offer | null } | null)?.offer);
  type Payload = { offer?: Offer | null; previous_price?: number | null; price_changed_at?: string; price_history?: PricePoint[]; refresh_attempt_at?: string } | null;
  const priceFor = (gtin: string | null, store: string | null) => {
    if (!gtin) return null;
    const matches = all.flatMap((r) => {
      const p = r.payload as Payload;
      if (!p?.offer || p.offer.price == null || !sameUpc(p.offer.upc, gtin)) return [];
      const src = ONLINE_PRICE_SOURCES[r.source];
      return [{ r, p, offer: p.offer, price: p.offer.price, src, local: servesStore(scopeOf(config, src?.site), p.offer.returnedStore, store) }];
    }).sort((a, b) => Number(b.local) - Number(a.local) || b.r.fetched_at.localeCompare(a.r.fetched_at));
    const best = matches[0];
    if (!best) return null;
    // Prix du magasin de l'achat retenu : seuls les relevés de ce magasin comptent pour son suivi.
    const same = matches.filter((m) => !best.local || m.local);
    const latest = same.map((m) => m.r.fetched_at).sort().pop() ?? best.r.fetched_at;
    const failedAt = [...same.map((m) => ({ at: m.p.refresh_attempt_at ?? "", done: m.r.fetched_at })).filter((x) => x.at > x.done).map((x) => x.at),
      ...failures.filter((t) => sameUpc(t.gtin, gtin) && (!best.local || servesStore("local", t.store, store)) && t.updated_at > latest).map((t) => t.updated_at)].sort().pop() ?? null;
    return { site: best.src?.site ?? null, url: best.src?.productUrl(best.r.gtin.slice(5)) ?? null, itemId: best.r.gtin.slice(5), upc: best.offer.upc, title: best.offer.title, price: best.price, wasPrice: best.offer.wasPrice, promotion: best.offer.promotion, inStock: best.offer.inStock,
      observedAt: best.r.fetched_at, latestAt: latest, failedAt, sources: [...new Set(same.map((m) => m.r.source))], store: best.offer.returnedStore, location: best.offer.returnedLocation, localized: best.local,
      previousPrice: best.p.previous_price ?? null, changedAt: best.p.price_changed_at ?? null, readings: best.p.price_history?.length ?? 1 };
  };
  // Identification commerciale : une fiche de l'enseigne au code-barres du produit suffit, quels que soient le magasin, la fraîcheur du prix ou les crédits.
  const knows = (gtin: string | null) => !!gtin && all.some((r) => sameUpc((r.payload as Payload)?.offer?.upc, gtin));
  return { nextCheckAt: new Date(refreshWindowStart().getTime() + 86_400_000).toISOString(), priceFor, knows };
}

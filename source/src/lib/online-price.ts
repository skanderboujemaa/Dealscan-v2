// Prix en ligne non localisé : règles pures, communes à toutes les enseignes et à tous les fournisseurs.
// Le magasin n'est jamais déduit de la demande ; un prix du site de l'enseigne n'est jamais présenté comme un prix de magasin.
import { variantFromEvidence } from "./merchant-matching";
import { isValidGtin } from "./product-identity";

export type OnlineBinding = { taskId: string; attempt: number; itemId: string; gtin: string; title: string; variantKey: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
const digits = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? String(v) : typeof v === "string" && /^\d{1,30}$/.test(v) ? v : null);
const norm = (v: unknown) => (typeof v === "string" ? v.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() : "");
const gtin14 = (v: unknown) => { const d = digits(v); return d && d.length <= 14 && isValidGtin(d.padStart(14, "0")) ? d.padStart(14, "0") : null; };

/** Qualifie le prix d'une fiche du site de l'enseigne pour une surveillance en ligne : marché (canal), article, code-barres,
 * variante, vendeur, devise, disponibilité et prix sont vérifiés ; le magasin retourné est conservé comme simple constat. */
export function qualifyOnlinePrice(t: OnlineBinding, body: unknown, fetchedAt: string, market: { domain: string; sellers: string[]; currency: string; provider: string; country?: string; currencySymbols?: string[] }) {
  const reasons: string[] = [];
  const j = (body ?? {}) as Loose;
  const p = j["product"] as Loose | undefined;
  const b = (p?.["buybox_winner"] ?? j["buybox_winner"]) as Loose | undefined;
  const loc = (j["location_info"] ?? j["request_metadata"]?.location) as Loose | undefined;
  if (j["request_info"]?.success !== true) reasons.push("provider_failure");
  if (j["request_parameters"]?.walmart_domain !== market.domain) reasons.push("market_unconfirmed");
  if (!p || digits(p["item_id"]) !== digits(t.itemId)) reasons.push("item_mismatch");
  if (!gtin14(p?.["upc"]) || gtin14(p?.["upc"]) !== gtin14(t.gtin)) reasons.push("barcode_mismatch");
  const title = norm(p?.["title"]);
  if (!title || !t.variantKey || (title !== norm(t.title) && variantFromEvidence({ merchantTitle: String(p?.["title"]) })?.key !== t.variantKey)) reasons.push("variant_unconfirmed");
  if (!market.sellers.includes(norm(b?.["seller"]?.name))) reasons.push("seller_unconfirmed");
  // Devise : le code donné par la fiche fait foi ; sans code, la devise du marché configuré est déduite, seulement si le marché et le vendeur
  // sont confirmés (motifs distincts ci-dessus) et que rien ne la contredit. La provenance est conservée dans la preuve.
  // All explicit currency evidence must agree. Missing evidence may be inferred;
  // malformed, contradictory or unsupported explicit evidence may not be ignored.
  const expected = market.currency.trim().toUpperCase();
  const rawCodes: unknown[] = [b?.["currency"], b?.["currency_code"], b?.["price_currency"], p?.["currency"], p?.["currency_code"]];
  const present = rawCodes.filter(v => v !== undefined && v !== null && !(typeof v === "string" && !v.trim()));
  const codes = present.map(v => typeof v === "string" ? v.trim().toUpperCase() : "");
  const stated = codes[0];
  const rawSymbols: unknown[] = [b?.["currency_symbol"], p?.["currency_symbol"]];
  const symbols = rawSymbols.filter(v => v !== undefined && v !== null && !(typeof v === "string" && !v.trim()));
  const allowed = market.currencySymbols ?? [];
  if (!/^[A-Z]{3}$/.test(expected) || codes.some(v => !/^[A-Z]{3}$/.test(v) || v !== expected) || symbols.some(v => typeof v !== "string" || !allowed.includes(v.trim()))) reasons.push("currency_contradicted");
  const currencySource = codes.length && codes.every(v => v === expected) ? "provider_stated" : "market_inferred";
  if (b?.["availability"]?.in_stock !== true) reasons.push("availability_unconfirmed");
  const price = b?.["price"];
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || price > 1_000_000 || Math.abs(price * 100 - Math.round(price * 100)) > 1e-6) reasons.push("price_invalid");
  if (!Number.isFinite(Date.parse(fetchedAt))) reasons.push("timestamp_invalid");
  const returnedStore = digits(loc?.["store_id"] ?? loc?.["store"]?.id);
  const observed = { seller: norm(b?.["seller"]?.name) || null, currency: stated ?? null,
    // Noms des champs de l'offre (jamais leurs valeurs) : un refus reste diagnosticable sans nouvelle requête.
    offerFields: b ? Object.keys(b).sort().slice(0, 40) : [], currencySymbol: typeof b?.["currency_symbol"] === "string" ? String(b["currency_symbol"]).slice(0, 8) : null, inStock: b?.["availability"]?.in_stock ?? null, returnedStore };
  if (reasons.length) return { reasons, proof: null, observed };
  return { reasons: [] as string[], observed, proof: { task_id: t.taskId, attempt: t.attempt, provider: market.provider, item_id: t.itemId, gtin: t.gtin, variant_key: t.variantKey, seller: "merchant", zone_key: "online", channel: "online",
    currency: market.currency, usage_rights: "internal_use_and_mutualization", kind: "advertised", available: true, unit_price: price as number, fetched_at: fetchedAt, price_scope: "online_unlocalized", returned_store: returnedStore, currency_source: currencySource, market_country: market.country ?? null } };
}

/** Suite donnée à la correspondance marchande par un relevé réglé : « renew » quand la fiche relue confirme l'identité exacte,
 * « requalify » quand le marché, l'article, le code-barres ou la variante ne sont pas confirmés, « none » pour une panne passagère. */
const UNCERTAIN_IDENTITY = ["market_unconfirmed", "item_mismatch", "barcode_mismatch", "variant_unconfirmed"];
const TRANSIENT_IDENTITY = ["binding_invalid", "provider_failure"];
export function matchReadingOutcome(reasons: string[]): { action: "renew" | "requalify" | "none"; reasons: string[] } {
  const uncertain = reasons.filter((r) => UNCERTAIN_IDENTITY.includes(r));
  if (uncertain.length) return { action: "requalify", reasons: uncertain };
  return { action: reasons.some((r) => TRANSIENT_IDENTITY.includes(r)) ? "none" : "renew", reasons: [] };
}

/** Prochain relevé réellement programmé par le planificateur général : le réveil unique posé après une activation (first_at) ou le
 * prochain passage quotidien (daily_utc, « HH:MM » UTC) ; rien quand aucun des deux n'existe. */
export function nextCollectionAt(schedule: unknown, now: Date): string | null {
  const s = (schedule ?? {}) as { first_at?: unknown; daily_utc?: unknown };
  const out: string[] = [];
  const first = nextScheduledRun([s.first_at], now);
  if (first) out.push(new Date(first).toISOString());
  const m = typeof s.daily_utc === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s.daily_utc) : null;
  if (m) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(m[1]), Number(m[2])));
    if (d.getTime() <= now.getTime()) d.setUTCDate(d.getUTCDate() + 1);
    out.push(d.toISOString());
  }
  return out.sort()[0] ?? null;
}

/** Suite d'un cycle de relevés : un produit dont le relevé a consommé sa tâche laisse la place au suivant ; tout autre résultat
 * (rien à relever, budget ou quota fermé, facturation incertaine) arrête le cycle sans nouvel appel. */
const NEXT_PRODUCT = new Set(["price_recorded_no_new_opportunity", "opportunity_opened", "price_rejected", "publication_refused", "publication_scope_refused", "publication_disabled", "publication_uncertain"]);
export const collectionContinues = (status: string) => NEXT_PRODUCT.has(status);

/** Prochain passage d'une programmation bornée : le premier horaire strictement à venir ; aucun après le dernier passage (arrêt automatique). */
export function nextScheduledRun(runs: unknown, now: Date): string | null {
  if (!Array.isArray(runs)) return null;
  const upcoming = runs.filter((r): r is string => typeof r === "string" && Number.isFinite(Date.parse(r)) && Date.parse(r) > now.getTime());
  return upcoming.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
}

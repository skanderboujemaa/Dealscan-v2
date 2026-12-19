import { permitNameFallback } from "./decision-core.ts";
import type { IdentBinding } from "./ident-binding.ts";
export type { IdentBinding } from "./ident-binding.ts";
import { packaging } from "../search-provider.ts";

export type IdentCandidateRow = { itemId: string; title: string | null; exactGtin: boolean };
export type IdentStep =
  | { operation: "search"; named: boolean }
  | { operation: "exhaust"; attemptId: string; of: "search" | "detail" }
  | { operation: "detail"; itemId: string }
  | { operation: null; reason: string };

const REFUSED = ["unconfirmed"];
const statusOf = (result: unknown) => (result && typeof result === "object" ? (result as { status?: unknown }).status : null);
/** Candidats enregistrés d'une recherche (vide si le résultat n'en porte pas). */
export function attemptCandidates(result: unknown): IdentCandidateRow[] {
  const rows=(result as {candidates?:unknown}|null)?.candidates;
  if (!Array.isArray(rows) || rows.length > 40) return [];
  const out:IdentCandidateRow[]=[];
  for(const r of rows){
    if (typeof r?.itemId!=="string" || !/^\d{1,30}$/.test(r.itemId) || /^0+$/.test(r.itemId)
      || typeof r.exactGtin!=="boolean" || (r.title!=null && typeof r.title!=="string")) return [];
    out.push({itemId:r.itemId, title:r.title??null, exactGtin:r.exactGtin});
  }
  return out;
}
/** Recherches par nom au plus pour une ligne, après la recherche par code-barres. */
export const MAX_NAMED_SEARCHES = 3;

/** Désignation de référence d'un produit (catalogue interne ou base gratuite de codes-barres) : sert à chercher et à filtrer, jamais à confirmer. */
export type IdentReference = { name: string; brand: string | null };
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const tokens = (s: string | null | undefined) => fold(s ?? "").split(/[^a-z0-9]+/).filter(Boolean);
const sizeOf = (s: string | null | undefined) => /\b(?:size|taille|sz)\s*([a-z0-9]+)\b/.exec(fold(s ?? ""))?.[1] ?? null;
const NOISE = new Set(["size", "taille", "sz", "ct", "count", "pack", "packs", "pk", "the", "of", "and", "with", "for", "de", "du", "des", "et", "avec", "pour", "la", "le", "les", "en"]);
/** Mots de gamme (sans chiffres ni mots de format) et numéros de variante (nombres isolés autres que la taille et la quantité). */
function profile(name: string) {
  const pack = packaging(name); const size = sizeOf(name);
  const all = tokens(name);
  const range = [...new Set(all.filter((w) => w.length > 1 && !/\d/.test(w) && !NOISE.has(w)))];
  // Les nombres suivis d'une unité (contenance, quantité) ne sont pas des numéros de variante.
  const bare = tokens(fold(name).replace(/\d+(?:[.,]\d+)?\s*(?:kg|g|ml|cl|l|oz|lbs?|ct|count|pk|packs?|x)\b/g, " "));
  const variant = [...new Set(bare.filter((w) => /^\d+$/.test(w) && w !== size && Number(w) !== pack.pack && Number(w) !== pack.amount))];
  return { pack, size, range, variant };
}
/** Motifs d'écart entre un candidat et les désignations de référence, vérifiés AVANT toute lecture payante de sa fiche :
 * marque, gamme, variante, taille, quantité, contenance. Liste vide = candidat compatible avec au moins une référence.
 * Sans référence ou sans titre, le candidat n'est pas lu. Le prix n'intervient jamais. */
export function candidateRejections(refs: IdentReference[], title: string | null | undefined): string[] {
  if (!refs.length) return ["no_reference"];
  if (!title?.trim()) return ["title_missing"];
  const have = new Set(tokens(title)); const got = packaging(title); const gotSize = sizeOf(title);
  let best: string[] | null = null;
  for (const ref of refs) {
    const want = profile(ref.name); const reasons: string[] = [];
    const brand = tokens(ref.brand).filter((w) => w.length > 1);
    if (brand.length && !brand.every((w) => have.has(w))) reasons.push("brand");
    if (want.range.length && want.range.filter((w) => have.has(w)).length / want.range.length < 0.6) reasons.push("range");
    if (want.variant.some((w) => !have.has(w))) reasons.push("variant");
    if (want.size && gotSize && want.size !== gotSize) reasons.push("size");
    if (want.pack.pack && got.pack && want.pack.pack !== got.pack) reasons.push("count");
    if (want.pack.amount && got.amount && (want.pack.unit !== got.unit || Math.abs(want.pack.amount - got.amount) > want.pack.amount * 0.01)) reasons.push("content");
    if (!reasons.length) return [];
    if (!best || reasons.length < best.length) best = reasons;
  }
  return best ?? ["no_reference"];
}
/** Termes de recherche générés depuis les désignations de référence, du plus précis au plus large, sans doublon :
 * désignation complète, puis gamme et variante, puis marque, début de gamme, variante et taille. */
export function searchTerms(refs: IdentReference[], max = 6): string[] {
  const out: string[] = []; const seen = new Set<string>();
  const add = (words: (string | null | undefined)[]) => {
    const kept: string[] = []; const used = new Set<string>();
    for (const w of words.join(" ").replace(/[^\p{L}\p{N}]+/gu, " ").split(" ")) { const k = fold(w); if (k && !used.has(k)) { used.add(k); kept.push(w); } }
    const term = kept.join(" ").slice(0, 120).trim(); const key = fold(term);
    if (term && !seen.has(key)) { seen.add(key); out.push(term); }
  };
  for (const ref of refs) {
    const p = profile(ref.name);
    add([ref.brand, ref.name]);
    add([ref.brand, ...p.range, ...p.variant]);
    add([ref.brand, ...p.range.slice(0, 3), ...p.variant, p.size ? `size ${p.size}` : null]);
  }
  return out.slice(0, max);
}

export type IdentStepOptions = {
  /** Motifs d'écart d'un candidat (liste vide = compatible). Sans filtre, seul un code-barres exact affiché autorise une lecture. */
  gate?: (candidate: IdentCandidateRow) => string[];
  /** Départage quand plusieurs candidats compatibles restent. */
  pick?: (candidates: IdentCandidateRow[]) => string | null;
  /** Fiches déjà refusées pour ce code-barres (historique et mémoire partagée) : jamais relues. */
  rejected?: Iterable<string>;
};
/** Prochain pas permis. Une tentative n'est jamais relancée : « released » (rapprochée, non facturée) et « exhausted »
 * (recherche sans candidat compatible, ou fiche refusée) restent dans l'historique mais ne bloquent plus.
 * Ordre : recherche par code-barres, puis recherches par nom (MAX_NAMED_SEARCHES au plus). Une fiche n'est lue que si le
 * candidat affiche le code-barres exact ou passe le filtre ; un candidat unique n'est pas lu pour autant. Seule la fiche confirme. */
export function nextIdentStep(binding: IdentBinding, options: IdentStepOptions = {}): IdentStep {
  const exhaustedSearches = binding.attempts.filter((a) => a.operation === "search" && a.state === "exhausted").length;
  const named = exhaustedSearches > 0;
  const live = binding.attempts.filter((a) => a.state !== "released" && a.state !== "exhausted");
  const detail = live.find((a) => a.operation === "detail");
  if (detail) {
    if (detail.state !== "settled" || !detail.result) return { operation: null, reason: "detail_not_settled_or_proof_missing" };
    if (["provider_failure","wrong_market"].includes(String(statusOf(detail.result)))) return {operation:null,reason:"provider_or_proof_blocked"};
    return detail.state === "settled" && REFUSED.includes(String(statusOf(detail.result)))
      ? { operation: "exhaust", attemptId: detail.id, of: "detail" } : { operation: null, reason: "detail_already_attempted" };
  }
  const search = live.find((a) => a.operation === "search");
  if (!search) return exhaustedSearches > MAX_NAMED_SEARCHES ? { operation: null, reason: "search_terms_exhausted" } : { operation: "search", named };
  if (search.state !== "settled") return { operation: null, reason: "search_not_settled" };
  if (permitNameFallback(search, exhaustedSearches)) return { operation: "exhaust", attemptId: search.id, of: "search" };
  if (statusOf(search.result) !== "candidates") return { operation: null, reason: "provider_or_proof_blocked" };
  const rows=(search.result as {candidates?:unknown}|null)?.candidates;
  if(!Array.isArray(rows) || rows.length!==attemptCandidates(search.result).length) return {operation:null,reason:"provider_or_proof_blocked"};
  const rejected = new Set(options.rejected ?? []);
  for (const a of binding.attempts) {
    if(a.operation!=="detail" || a.state!=="exhausted")continue;
    const item=(a.result as {rejection?:{returned?:{itemId?:unknown}}}|null)?.rejection?.returned?.itemId;
    if(typeof item==="string") rejected.add(item);
  }
  const eligible = attemptCandidates(search.result).filter((c) => !rejected.has(c.itemId) && (c.exactGtin || (options.gate ? options.gate(c).length === 0 : false)));
  if (!eligible.length) return { operation: "exhaust", attemptId: search.id, of: "search" };
  const exact = eligible.filter((c) => c.exactGtin);
  const chosen = exact.length === 1 ? exact[0]?.itemId : exact.length > 1 ? undefined : eligible.length === 1 ? eligible[0]?.itemId : options.pick?.(eligible);
  if (!chosen || !eligible.some((c) => c.itemId === chosen)) return { operation: null, reason: "ambiguous_candidates" };
  return { operation: "detail", itemId: chosen };
}

/** Code-barres à 12 chiffres envoyé au fournisseur ; le pont le ramène à 14 chiffres pour la réservation. */
export function providerGtin(gtin14: string): string {
  return gtin14.replace(/^00(?=\d{12}$)/, "");
}

/** Suite d'un pas automatique : « close » = ligne terminée (confirmée, ou plus aucun pas permis), jamais rejouée ; « halt » = arrêt
 * général sans nouvel appel (facturation incertaine, réservation refusée, solde illisible) ; « continue » = pas suivant de la même ligne. */
const HALT_REASONS = ["detail_already_attempted", "provider_or_proof_blocked", "detail_not_settled_or_proof_missing", "search_not_settled", "exhaust_refused", "exhaust_pending"];
const NEXT_STEP = ["candidates", "no_candidates", "unconfirmed", "provider_failure", "wrong_market"];
export function autoOutcome(r: { status?: unknown; reason?: unknown }): "close" | "halt" | "continue" {
  if (r.status === "identity_candidate" || r.status === "no_active_grant") return "close";
  if (r.status === "stopped") return HALT_REASONS.includes(String(r.reason)) ? "halt" : "close";
  return typeof r.status === "string" && NEXT_STEP.includes(r.status) ? "continue" : "halt";
}

/** Lignes à présenter à la requalification : une seule par correspondance mise en doute par un relevé, choisie parmi les lignes du même
 * produit et de la même enseigne qui portent une surveillance. La décision (justification, plafonds, enveloppe) reste en base. */
export function requalifyTargets(
  rows: { id: string; product_id: string | null; merchant_id: string | null }[],
  doubted: { product_id: string; merchant_id: string }[],
  watchedItems: ReadonlySet<string>,
): { item: string; productId: string; merchantId: string }[] {
  const out: { item: string; productId: string; merchantId: string }[] = [];
  const seen = new Set<string>();
  for (const m of doubted) {
    const key = `${m.merchant_id}|${m.product_id}`;
    if (seen.has(key)) continue;
    const row = rows.find((r) => r.product_id === m.product_id && r.merchant_id === m.merchant_id && watchedItems.has(r.id));
    if (!row) continue;
    seen.add(key);
    out.push({ item: row.id, productId: m.product_id, merchantId: m.merchant_id });
  }
  return out;
}

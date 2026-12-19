// Fournisseur de recherche externe interchangeable : le moteur ne connaît que cette interface.
import { isNegativeExpired } from "./product-identity.ts";
import { sameCode, sameStore, storeKey } from "./ident/decision-core.ts";

export type SerpItem = { title: string; url: string; domain: string; description: string };
export interface SearchProvider {
  key: string;
  costPerQueryUsd: number;
  /** Une requête Standard simple, sans opérateur payant. */
  search(query: string): Promise<{ items: SerpItem[]; costUsd: number; ms: number }>;
}

/** Interrupteur de production : désactivé tant que les droits d'exploitation ne sont pas validés. */
export const externalSearchEnabled = (env: Record<string, string | undefined>) => env["DEALSCAN_EXTERNAL_SEARCH_ENABLED"] === "true";

/** Opérateurs qui multiplient le coût ou contournent la règle « filtrage dans notre moteur ». */
export const hasPaidOperator = (q: string) => /\b(site|inurl|intitle|allintitle|related):/i.test(q);

export const identityQuery = (p: { gtin?: string | null; receiptCode?: string | null; description?: string | null }) =>
  [p.gtin, p.receiptCode && p.receiptCode !== p.gtin ? p.receiptCode : null, p.description].filter(Boolean).join(" ").trim();
export const priceQuery = (p: { merchantName: string; productName: string; gtin: string }) => `${p.merchantName} ${p.productName} ${p.gtin}`.trim();

/** Clé de déduplication : une recherche par méthode et par référence / contexte. */
export const searchKey = (purpose: "identity" | "price", subject: string) => `${purpose}:${subject}`;

/** Consulter la mémoire avant tout appel : succès réutilisé, échec non relancé avant expiration. */
export function shouldSearch(prior: { found: boolean; fetchedAt: string } | null, now = Date.now()) {
  if (!prior) return { call: true, reason: "unknown" as const };
  if (prior.found) return { call: false, reason: "reuse_success" as const };
  return isNegativeExpired(prior.fetchedAt, now) ? { call: true, reason: "negative_expired" as const } : { call: false, reason: "negative_cooldown" as const };
}

/** Preuve d'identité : le code doit apparaître dans un résultat ; le nom seul ne suffit jamais. */
export function identityEvidence(items: SerpItem[], codes: string[]) {
  const hits = items.filter((i) => codes.some((c) => c && `${i.title} ${i.description} ${i.url}`.includes(c)));
  return { codeFound: hits.length > 0, hits: hits.map((h) => ({ url: h.url, domain: h.domain, title: h.title })) };
}

/** Prix indicatif pour une enseigne précise : filtré dans notre moteur par domaine, jamais vérifié. */
export function indicativePrice(items: SerpItem[], merchantDomain: string, gtin: string) {
  for (const i of items) {
    if (!i.domain.endsWith(merchantDomain)) continue;
    const text = `${i.title} ${i.description}`;
    const m = text.match(/(?:CAD\s?\$?|\$)\s?(\d{1,4}(?:[.,]\d{2}))/);
    if (m) return { unitPrice: Number(m[1]!.replace(",", ".")), url: i.url, gtinOnPage: text.includes(gtin), kind: "advertised" as const, verified: false as const };
  }
  return null;
}

// ---- Fournisseurs d'offres structurées (fiche produit d'une enseigne), même contrat interchangeable ----
export type OfferCandidate = { itemId: string; productId: string | null; title: string; price: number | null };
export type Offer = {
  itemId: string; productId: string | null; upc: string | null; title: string | null; brand: string | null;
  price: number | null; wasPrice: number | null; promotion: string | null; inStock: boolean | null;
  /** Nature du prix : « online » = prix du site de l'enseigne, jamais un prix d'étagère en magasin. */
  channel?: "online" | "store" | null;
  seller: string | null; currency: string | null; returnedStore: string | null; returnedLocation: string | null;
};
export interface OfferProvider {
  key: string;
  merchantDomain: string;
  searchProducts(term: string): Promise<{ candidates: OfferCandidate[]; credits: number; ms: number }>;
  /** Recherche web par code-barres : fiches de l'enseigne trouvées (candidats) et désignations citant le code (hypothèses). */
  webSearch?(code: string, label?: string | null): Promise<{ candidates: OfferCandidate[]; hints: string[]; credits: number; ms: number; evidence?: unknown }>;
  /** Solde réel de crédits chez le fournisseur (appel gratuit). */
  balance?(): Promise<number | null>;
  getProduct(itemId: string, opts?: { storeId?: string | null; postalCode?: string | null }): Promise<{ offer: Offer | null; credits: number; ms: number; raw: Record<string, unknown> }>;
}

/** Même code-barres, sans tenir compte des zéros de tête (UPC-A 12 chiffres / EAN-13 / GTIN-14). */
export const sameUpc = (a: string | null | undefined, b: string | null | undefined) => sameCode(a,b);
/** Numéro de magasin tel qu'un fournisseur l'attend (« store:03007 » → « 3007 »). */
export const storeNumber = (zoneKey: string | null | undefined) => (zoneKey?.startsWith("store:") ? storeKey(zoneKey.slice(6)) : null);

/** Le magasin demandé et le magasin retourné sont conservés séparément ; un prix n'est localisé que s'ils coïncident. */
export function offerLocation(requestedStore: string | null, returnedStore: string | null) {
  return { requested_store: requestedStore, returned_store: returnedStore, location_verified: sameStore(requestedStore,returnedStore) };
}

// ---- Intelligence de sélection DealScan : commune à tous les fournisseurs, aucune règle propre à une enseigne ----
export type ProductFacts = { brand: string | null; name: string | null; quantityLabel: string | null; paidPrice?: number | null };
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const words = (s: string | null | undefined) => fold(s ?? "").replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length > 1);

/** Marque réelle : parmi les marques listées, celle qui recoupe la désignation ; sinon la première. Les autres sont parasites. */
export function realBrand(p: ProductFacts) {
  const brands = (p.brand ?? "").split(/[,/;|]/).map((b) => b.trim()).filter(Boolean);
  const name = words(p.name);
  return brands.find((b) => words(b).every((w) => name.includes(w))) ?? brands.find((b) => name.length > 0 && name.every((w) => words(b).includes(w))) ?? brands[0] ?? null;
}

/** Requête propre : marque réelle, désignation, format ; aucun mot répété. */
export function offerSearchTerm(p: ProductFacts) {
  const seen = new Set<string>();
  return [realBrand(p), p.name, p.quantityLabel].filter(Boolean).join(" ").split(/\s+/)
    .filter((w) => { const k = fold(w).replace(/[^a-z0-9]/g, ""); if (!k || seen.has(k)) return false; seen.add(k); return true; }).join(" ").slice(0, 120);
}

/** Format lu dans un libellé : contenance ramenée en g ou ml, et nombre d'unités du conditionnement. */
export function packaging(text: string | null | undefined) {
  const t = fold(text ?? "").replace(/(\d),(\d)/g, "$1.$2");
  const pack = t.match(/(\d+)\s*x\s*\d/) ?? t.match(/pack of (\d+)/) ?? t.match(/(\d+)[\s-]*(?:packs?|pk|ct|count|unites?)\b/);
  const size = [...t.matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|cl|l)\b/g)].pop();
  const factor: Record<string, number> = { kg: 1000, g: 1, l: 1000, cl: 10, ml: 1 };
  return {
    amount: size ? Number(size[1]) * factor[size[2]!]! : null,
    unit: size ? (size[2] === "kg" || size[2] === "g" ? "g" : "ml") : null,
    pack: pack ? Number(pack[1]) : null,
  };
}

export type RankedCandidate = { candidate: OfferCandidate; score: number; proven: boolean };
/** Classe TOUS les candidats : marque, désignation, format, conditionnement. Le prix n'intervient jamais : DealScan cherche des prix qui ont changé.
 * Une fiche déjà lue dont le code-barres diffère est écartée ; une fiche dont le code-barres concorde passe en tête.
 * Le classement ne confirme jamais : seule une preuve d'identité (code-barres concordant) confirme. */
export function rankCandidates(p: ProductFacts & { gtin: string }, candidates: OfferCandidate[], knownUpcByItem: Record<string, string | null> = {}): RankedCandidate[] {
  const brand = words(realBrand(p)); const name = words(p.name); const want = packaging(p.quantityLabel ?? p.name);
  const share = (need: string[], have: string[]) => (need.length ? need.filter((w) => have.includes(w)).length / need.length : 0);
  const seen = new Set<string>();
  const ranked: RankedCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate.itemId || seen.has(candidate.itemId)) continue;
    seen.add(candidate.itemId);
    if (candidate.itemId in knownUpcByItem) {
      if (sameUpc(knownUpcByItem[candidate.itemId], p.gtin)) ranked.push({ candidate, score: 1000, proven: true });
      continue; // erreur de sélection déjà constatée : jamais reproposée pour ce produit
    }
    const title = words(candidate.title); const got = packaging(candidate.title);
    let score = 30 * share(brand, title) + 30 * share(name, title);
    if (want.amount && got.amount) score += want.unit === got.unit && Math.abs(want.amount - got.amount) <= want.amount * 0.01 ? 25 : -25;
    if (want.pack && got.pack) score += want.pack === got.pack ? 10 : -15;
    else if (!want.pack && got.pack && got.pack > 1) score -= 5;
    ranked.push({ candidate, score: Math.round(score), proven: false });
  }
  return ranked.sort((a, b) => b.score - a.score);
}

/** Score minimal pour dépenser une lecture de fiche sur un candidat. */
export const MIN_CANDIDATE_SCORE = 40;
const titleWords = (t: string | null | undefined) => fold((t ?? "").replace(/([a-zà-ÿ])([A-Z])/g, "$1 $2")).split(/[^a-z0-9]+/).filter(Boolean);
/** Recoupement d'un libellé abrégé de ticket avec un titre commercial, de 0 à 1 (1 = chaque élément du libellé se retrouve dans le titre).
 * Un nombre doit figurer tel quel ; « S5 » vaut « Size 5 » ; un mot vaut un début de mot (« BAGUETT ») ou les initiales de mots consécutifs (« HF » = HuggFit).
 * Les lettres isolées sont ignorées. Le prix n'intervient jamais. */
export function labelAffinity(label: string | null | undefined, title: string | null | undefined) {
  const tw = titleWords(title);
  const tokens = fold(label ?? "").split(/[^a-z0-9]+/).filter((t) => t.length >= 2 || /\d/.test(t));
  if (!tokens.length || !tw.length) return 0;
  const hit = (t: string) => {
    if (tw.includes(t)) return true;
    const sized = /^([a-z]+)(\d+)$/.exec(t);
    if (sized) return tw.some((w, i) => w.startsWith(sized[1]!) && tw[i + 1] === sized[2]);
    if (/^\d+$/.test(t)) return false;
    return tw.some((w) => w.startsWith(t)) || tw.some((_, i) => i + t.length <= tw.length && [...t].every((ch, k) => tw[i + k]![0] === ch));
  };
  return tokens.filter(hit).length / tokens.length;
}
const STOP = new Set(["in", "with", "and", "of", "the", "de", "du", "des", "et", "avec", "au", "aux", "la", "le", "les", "en", "pour", "for", "sans"]);
const significant = (s: string | null | undefined) => [...new Set(titleWords(s).filter((w) => (w.length > 1 || /\d/.test(w)) && !STOP.has(w)))];
/** Part des mots d'une désignation (base de codes-barres) retrouvés dans un titre commercial, de 0 à 1. */
export function nameShare(name: string | null | undefined, title: string | null | undefined) {
  const need = significant(name); const have = new Set(titleWords(title));
  return need.length ? need.filter((w) => have.has(w)).length / need.length : 0;
}
/** Requête courte tirée d'une désignation : ses six premiers mots utiles. */
export const searchHint = (name: string | null | undefined) => significant(name).slice(0, 6).join(" ");
/** Part des lettres d'un libellé abrégé de ticket expliquées, dans l'ordre, par les mots d'un titre : chaque morceau du libellé
 * commence un mot et en suit les lettres (« LEVT » = Levitts, « MTL » = Montreal). De 0 à 1 ; sert à classer, jamais à confirmer. */
export function abbreviationCover(label: string | null | undefined, title: string | null | undefined) {
  const L = fold(label ?? "").replace(/[^a-z0-9]/g, ""); const W = titleWords(title);
  if (!L || !W.length) return 0;
  const fits = (i: number, k: number, w: string) => {
    if (L[i] !== w[0]) return false;
    let p = 1;
    for (let x = 1; x < k; x++) { const at = w.indexOf(L[i + x]!, p); if (at < 0) return false; p = at + 1; }
    return true;
  };
  const memo = new Map<number, number>();
  const best = (i: number, j: number): number => {
    if (i >= L.length || j >= W.length) return 0;
    const key = i * 1000 + j; const hit = memo.get(key);
    if (hit != null) return hit;
    let v = Math.max(best(i + 1, j), best(i, j + 1));
    for (let k = 1; i + k <= L.length && fits(i, k, W[j]!); k++) v = Math.max(v, k + best(i + k, j + 1));
    memo.set(key, v);
    return v;
  };
  return best(0, 0) / L.length;
}
/** Fiche à vérifier d'après la désignation donnée par une base de codes-barres pour ce code exact : le titre doit reprendre
 * au moins les trois quarts de cette désignation, sans contredire son format ; une désignation courte (moins de trois mots)
 * doit en plus expliquer le libellé abrégé du ticket. Le prix n'intervient jamais ; seul le code-barres de la fiche confirmera. */
export function selectNamed(label: string | null | undefined, dbNames: string[], candidates: OfferCandidate[], known: Record<string, string | null>) {
  const seen = new Set<string>();
  const scored = candidates.filter((c) => c.itemId && !(c.itemId in known) && !seen.has(c.itemId) && !!seen.add(c.itemId)).map((c) => {
    const cover = abbreviationCover(label, c.title); const got = packaging(c.title);
    const share = Math.max(0, ...dbNames.map((n) => {
      const s = nameShare(n, c.title); const want = packaging(n);
      if (s < 0.75 || (want.amount && got.amount && (want.unit !== got.unit || Math.abs(want.amount - got.amount) > want.amount * 0.01))) return 0;
      return significant(n).length >= 3 || cover >= 0.6 ? s : 0;
    }));
    return { c, share, cover };
  }).filter((x) => x.share > 0).sort((a, b) => b.share + b.cover - (a.share + a.cover));
  const top = scored[0];
  return top ? { itemId: top.c.itemId, score: Math.round(50 * (top.share + top.cover)) as number | null } : null;
}
/** Au-delà, un libellé recoupe trop de fiches pour désigner un produit : aucune lecture sur cette seule base. */
export const MAX_LABEL_MATCHES = 5;
/** Lectures de fiche au plus pour un produit sans désignation (dont deux au plus sur un résultat de recherche par code non recoupé). */
export const MAX_UNNAMED_READS = 5;
/** Choix de la fiche à vérifier pour un produit sans désignation, après analyse de tous les résultats réunis :
 * d'abord une fiche trouvée par le code-barres lui-même, sinon une fiche dont le titre recoupe tout le libellé du ticket,
 * la plus proche des désignations trouvées sur le web en premier. Seul le code-barres de la fiche confirmera. */
export function selectUnnamed(label: string | null | undefined, hints: string[], candidates: OfferCandidate[], known: Record<string, string | null>, exactIds: Set<string>, exactReads: number) {
  const seen = new Set<string>();
  const all = candidates.filter((c) => c.itemId && !seen.has(c.itemId) && !!seen.add(c.itemId));
  const unread = all.filter((c) => !(c.itemId in known));
  const exact = exactReads < 2 ? unread.find((c) => exactIds.has(c.itemId)) : undefined;
  if (exact) return { itemId: exact.itemId, score: null as number | null };
  const full = all.filter((c) => labelAffinity(label, c.title) === 1);
  if (full.length === 0 || full.length > MAX_LABEL_MATCHES) return null;
  const share = (c: OfferCandidate) => Math.max(0, ...hints.map((h) => { const need = titleWords(h); const have = titleWords(c.title); return need.length ? need.filter((w) => have.includes(w)).length / need.length : 0; }));
  const best = full.filter((c) => !(c.itemId in known)).map((c) => ({ c, s: share(c) })).sort((x, y) => y.s - x.s)[0];
  return best ? { itemId: best.c.itemId, score: Math.round(60 + 40 * best.s) as number | null } : null;
}
/** Libellé imprimé sur le ticket utilisable comme requête (au moins trois caractères dont une lettre). */
export const descriptionTerm = (d: string | null | undefined) => { const v = (d ?? "").replace(/\s+/g, " ").trim().slice(0, 60); const k = fold(v).replace(/[^a-z0-9]/g, ""); return k.length >= 3 && /[a-z]/.test(k) ? v : null; };

/** Début de la fenêtre d'actualisation quotidienne en cours (6 h, heure de Montréal par défaut). Les prix relevés avant sont à actualiser. */
export function refreshWindowStart(now = new Date(), timeZone = "America/Toronto", hour = 6) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now).map((x) => [x.type, x.value]));
  const elapsed = ((Number(parts["hour"]) - hour + 24) % 24) * 3600 + Number(parts["minute"]) * 60 + Number(parts["second"]);
  return new Date(Math.floor(now.getTime() / 1000) * 1000 - elapsed * 1000);
}

// ---- Mémoire évolutive : rien n'est figé, chaque connaissance a une durée de validité selon sa nature ----
export type KnowledgeKind = "provider_item" | "search_miss" | "selection_error" | "confirmed_match";
/** Valeurs par défaut en jours ; réglables sans code dans engine_controls.knowledge_validity. */
export const DEFAULT_VALIDITY_DAYS: Record<KnowledgeKind, number> = { provider_item: 30, search_miss: 30, selection_error: 90, confirmed_match: 180 };
export type Validity = Partial<Record<KnowledgeKind, number>>;
export function isFresh(kind: KnowledgeKind, at: string | null | undefined, now = Date.now(), validity: Validity = {}) {
  const custom = Number(validity[kind]);
  const days = Number.isFinite(custom) && custom > 0 ? custom : DEFAULT_VALIDITY_DAYS[kind];
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) && t <= now && now - t <= days * 86_400_000;
}
/** Une correspondance confirmée périmée reste utilisable : elle est « à reconfirmer » par la prochaine collecte déjà programmée, jamais par un appel dédié. */
export const matchState = (confirmedAt: string | null | undefined, now = Date.now(), validity: Validity = {}) => (isFresh("confirmed_match", confirmedAt, now, validity) ? ("confirmed" as const) : ("to_reconfirm" as const));

/** Une recherche est rangée sous sa requête, une fiche sous sa référence fournisseur, une correspondance sous le code-barres du produit. */
export const termKey = (term: string) => `search:${fold(term).replace(/[^a-z0-9]+/g, " ").trim()}`;

/** exactTerm : produit sans désignation connue, recherché par son identifiant exact (code-barres déduit du ticket). */
export type PilotTarget = ProductFacts & { gtin: string; receiptCode: string; status: string; store: string | null; exactTerm?: string | null; /** Autres recherches par identifiant, tentées seulement si rien n'est lisible. */ moreTerms?: string[]; /** Résultats déjà obtenus pour ce produit auprès d'autres fournisseurs. */ knownCandidates?: OfferCandidate[]; description?: string | null; /** Libellé imprimé sur le ticket, pour recouper un résultat web. */ label?: string | null; /** Désignations données par des bases de codes-barres pour ce code exact (hypothèses, jamais des preuves). */ dbNames?: string[]; /** Requêtes tirées de ces désignations. */ hints?: string[]; /** Prix du même magasin déjà relevé dans la fenêtre du jour par une autre source : aucune requête ici. */ covered?: boolean };
export type PilotRow = { key: string; found: boolean; payload: unknown; fetchedAt?: string | null };
type Retry = { fetchedAt: string | null } | null;
export type PilotStep =
  | { kind: "search"; key: string; target: PilotTarget; term: string; retryOf: Retry }
  | { kind: "product"; key: string; target: PilotTarget; itemId: string; selection: "pinned" | "ranked" | "refresh"; score: number | null; retryOf: Retry };

/** hint_terms : hypothèses de recherche (ex. fabricant déduit du préfixe du code-barres) ; jamais une preuve. */
type MatchPayload = { pinned_item_id?: string; search_keys?: string[]; hint_terms?: string[] } | null;
const upcOf = (r: PilotRow) => (r.payload as { offer?: { upc?: string | null } | null } | null)?.offer?.upc ?? null;
/** Seules les recherches et les lectures de fiche sont des requêtes ; une correspondance est une conclusion, pas un appel. */
export const callsOf = (r: PilotRow) => (/^(search|item):/.test(r.key) ? Number((r.payload as { calls?: number } | null)?.calls ?? 1) : 0);

/** Crédits fournisseur déjà engagés (réservés avant l'appel, ajustés au coût réel après). */
export const creditsOf = (rows: PilotRow[]) => rows.reduce((n, r) => n + (/^(search|item):/.test(r.key) ? Number((r.payload as { credits_total?: number } | null)?.credits_total ?? 0) : 0), 0);
/** Garde avant toute requête : jamais plus d'appels en cours que la concurrence autorisée par le forfait du fournisseur
 * (une réservation récente est un appel en cours ; chaque fiche reste verrouillée par sa propre réservation), jamais au-delà du plafond de crédits. */
export function pilotGate(rows: PilotRow[], cost: number, maxCredits: number | null, now = Date.now(), concurrency = 1) {
  const running = rows.filter((r) => {
    const p = r.payload as { state?: string; refresh_attempt_at?: string; refresh_done_at?: string } | null;
    const done = Date.parse(r.fetchedAt ?? "");
    const attempt = Date.parse(p?.refresh_attempt_at ?? "");
    const started = p?.state === "reserved" ? done : attempt > done && !(Date.parse(p?.refresh_done_at ?? "") >= attempt) ? attempt : NaN;
    return Number.isFinite(started) && now - started < 150_000;
  }).length;
  if (running >= Math.max(1, concurrency)) return "busy" as const;
  return maxCredits != null && creditsOf(rows) + cost > maxCredits ? ("budget_exhausted" as const) : ("ok" as const);
}

/** Un prix n'évite une requête à un autre fournisseur que s'il vient du même produit (code-barres), du magasin demandé, et de la fenêtre du jour. */
export function coveredBy(records: { upc: string | null | undefined; store: string | null | undefined; price: number | null | undefined; verified: boolean; fetchedAt: string | null | undefined }[], gtin: string, store: string | null, since: number) {
  if (!store) return false;
  return records.some((r) => r.verified && r.price != null && sameUpc(r.upc, gtin) && sameStore(r.store, store) && Date.parse(r.fetchedAt ?? "") >= since);
}

/** Garde sur le solde réel du fournisseur : jamais au-delà du solde ; une identification ne touche pas aux crédits réservés
 * à la prochaine actualisation quotidienne complète des produits déjà identifiés. */
export function creditGate(step: PilotStep, cost: number, balance: number | null, reserve: number) {
  if (balance == null) return "balance_unknown" as const;
  if (cost > balance) return "insufficient_credits" as const;
  const refresh = step.kind === "product" && step.selection === "refresh";
  return !refresh && balance - cost < reserve ? ("reserved_for_refresh" as const) : ("ok" as const);
}

/** Prochaine requête utile. Les correspondances sont recalculées à partir des fiches en mémoire :
 * - une fiche dont le code-barres concorde confirme le produit sans appel, même lue pour un autre produit ou avant une correction ;
 * - aucune recherche refaite ; une erreur de sélection ou un échec n'est écarté que pendant sa durée de validité ;
 * - références connues lues en premier, tentatives bornées, plafond strict. */
export function nextPilotStep(targets: PilotTarget[], rows: PilotRow[], maxRequests: number, opts: { maxTries?: number; now?: number; validity?: Validity; refreshBefore?: string | null; dailyLeft?: number; /** Fiches déjà lues par d'autres fournisseurs : référence → code-barres. */ foreignUpc?: Record<string, string | null> } = {}): PilotStep | null {
  const now = opts.now ?? Date.now(); const validity = opts.validity ?? {}; const maxTries = opts.maxTries ?? 3;
  targets = targets.filter((t) => !t.covered);
  if (rows.reduce((n, r) => n + callsOf(r), 0) >= maxRequests || (opts.dailyLeft ?? 1) <= 0) return null;
  const by = new Map(rows.map((r) => [r.key, r]));
  const items = rows.filter((r) => r.key.startsWith("item:") && r.found);
  const confirmed = (gtin: string) => items.some((r) => sameUpc(upcOf(r), gtin));
  const at = (r: PilotRow) => r.fetchedAt ?? new Date(now).toISOString();
  // Fiche qui fait encore foi pour ce produit : erreur de sélection récente, ou échec de lecture récent.
  const settled = (r: PilotRow) => isFresh(r.found ? "selection_error" : "search_miss", at(r), now, validity);
  const read = (target: PilotTarget, itemId: string, selection: "pinned" | "ranked" | "refresh", score: number | null): PilotStep => {
    const prior = by.get(`item:${itemId}`);
    return { kind: "product", key: `item:${itemId}`, target, itemId, selection, score, retryOf: prior ? { fetchedAt: prior.fetchedAt ?? null } : null };
  };
  // Actualisation quotidienne d'abord : une identité confirmée n'est jamais recherchée à nouveau, mais son prix est relu chaque jour.
  const refreshBefore = opts.refreshBefore ? Date.parse(opts.refreshBefore) : NaN;
  if (Number.isFinite(refreshBefore)) for (const target of targets) {
    const row = items.find((r) => sameUpc(upcOf(r), target.gtin));
    const seen = Math.max(Date.parse(row?.fetchedAt ?? ""), Date.parse((row?.payload as { refresh_attempt_at?: string } | null)?.refresh_attempt_at ?? "") || 0);
    if (row && seen < refreshBefore) return read(target, row.key.slice(5), "refresh", null);
  }
  for (const target of targets) {
    if (confirmed(target.gtin)) continue;
    const pinned = (by.get(`match:${target.gtin}`)?.payload as MatchPayload)?.pinned_item_id;
    const prior = pinned ? by.get(`item:${pinned}`) : undefined;
    if (pinned && (!prior || !settled(prior))) return read(target, pinned, "pinned", null);
  }
  for (const target of targets) {
    if (confirmed(target.gtin)) continue;
    const match = by.get(`match:${target.gtin}`)?.payload as MatchPayload;
    // Produit sans désignation : identifiant exact, puis libellé imprimé sur le ticket. Sinon marque, désignation et format.
    const plans = (target.exactTerm ? [target.exactTerm, ...(target.moreTerms ?? []), descriptionTerm(target.description)] : [offerSearchTerm(target)]).filter((v): v is string => !!v);
    const hints = target.exactTerm ? [...new Set([...(target.hints ?? []), ...(match?.hint_terms ?? [])])] : [];
    const valid = (k: string) => { const r = by.get(k); return r && (r.found || isFresh("search_miss", at(r), now, validity)) ? r : null; };
    const keys = [...new Set([...(match?.search_keys ?? []), ...plans.map(termKey), ...hints.map(termKey)])];
    const searches = keys.map(valid).filter((r): r is PilotRow => !!r);
    const search = (term: string): PilotStep => { const prior = by.get(termKey(term)); return { kind: "search", key: termKey(term), target, term, retryOf: prior ? { fetchedAt: prior.fetchedAt ?? null } : null }; };
    const listOf = (r: PilotRow | null | undefined) => (r?.payload as { candidates?: OfferCandidate[] } | null)?.candidates ?? [];
    const candidates = [...searches.flatMap(listOf), ...(target.knownCandidates ?? [])];
    // Une désignation donnée par une base de codes-barres est cherchée chez l'enseigne avant toute recherche web payante.
    const first = target.dbNames?.length && hints[0] ? hints[0] : plans[0];
    if (searches.length === 0 && candidates.length === 0) { if (first) return search(first); continue; }
    const known: Record<string, string | null> = {};
    for (const c of candidates) { const r = by.get(`item:${c.itemId}`); if (r && settled(r)) known[c.itemId] = r.found ? upcOf(r) : null; }
    const excluded = { ...(opts.foreignUpc ?? {}), ...known };
    if (!target.exactTerm) {
      if (Object.keys(known).length >= maxTries) continue;
      const best = rankCandidates(target, candidates, excluded).find((r) => !r.proven && r.score >= MIN_CANDIDATE_SCORE);
      if (best) return read(target, best.candidate.itemId, "ranked", best.score);
      continue;
    }
    if (Object.keys(known).length >= MAX_UNNAMED_READS) continue;
    // Tous les résultats sont réunis avant de choisir : les désignations trouvées sur le web sont d'abord recherchées chez l'enseigne.
    const named = selectNamed(target.label ?? target.description, target.dbNames ?? [], candidates, excluded);
    if (named) return read(target, named.itemId, "ranked", named.score);
    const pendingHint = hints.find((h) => !valid(termKey(h)));
    if (pendingHint) return search(pendingHint);
    const exact = new Set([target.exactTerm, ...(target.moreTerms ?? [])].flatMap((term) => listOf(by.get(termKey(term))).map((c) => c.itemId)));
    const best = selectUnnamed(target.label ?? target.description, hints, candidates, excluded, exact, Object.keys(known).filter((id) => exact.has(id)).length);
    if (best) return read(target, best.itemId, "ranked", best.score);
    const next = plans.find((term) => !valid(termKey(term)));
    if (next) return search(next);
  }
  return null;
}

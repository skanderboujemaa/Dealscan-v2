/** Mutualisation exacte des relevés de prix : une référence commerciale unique par contexte tarifaire compatible.
 * Règles pures, sans accès aux données. L'admissibilité, les quantités, les prix payés, les échéances et les remboursements
 * restent calculés par achat : ce module ne décide que du relevé qui peut servir à quelle surveillance. */

/** local : le prix varie selon le magasin (défaut) ; national : uniformité confirmée pour l'enseigne, un seul relevé pour tous les magasins. */
export type PricingScope = "local" | "national";
export type ScopeConfig = { default_scope?: PricingScope; merchants?: Record<string, PricingScope>; /** Partage entre utilisateurs : désactivé tant que les droits d'exploitation ne sont pas confirmés. */ commercial_sharing?: boolean } | null | undefined;

export const scopeOf = (config: ScopeConfig, merchant: string | null | undefined): PricingScope => {
  const merchants = config?.merchants;
  const specific = merchant && merchants && Object.hasOwn(merchants, merchant) ? merchants[merchant] : undefined;
  const selected = specific ?? config?.default_scope;
  return selected === "national" ? "national" : "local";
};
export const sharingEnabled = (config: ScopeConfig) => config?.commercial_sharing === true;

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
export const normStore = (s: string | null | undefined) => { const v = norm(s).replace(/^store:/, "").replace(/^0+(?=.)/, ""); return v || null; };

/** Un relevé sert un magasin s'il vient de ce magasin ; sous prix national confirmé, il sert tous les magasins de l'enseigne. */
export function servesStore(scope: PricingScope, returnedStore: string | null | undefined, store: string | null | undefined) {
  if (scope === "national") return true;
  if (scope !== "local") return false;
  const a = normStore(returnedStore); const b = normStore(store);
  return !!a && !!b && a === b;
}

export type PriceContext = { country: string; merchant: string; gtin: string; variant?: string | null; store: string | null; channel: string; seller: string; currency: string;
  /** Conditions du prix : "public" sans condition ; un prix réservé (membre, lot, coupon) forme un autre contexte. */ conditions?: string | null };

/** Clé d'un relevé mutualisable. Sans magasin connu sous prix local, aucun relevé commun n'est possible (null). */
export function collectionKey(ctx: PriceContext, scope: PricingScope): string | null {
  if (scope !== "national" && scope !== "local") return null;
  const zone = scope === "national" ? "national" : normStore(ctx.store);
  if (!zone || (scope === "local" && zone === "national") || !ctx.gtin || !ctx.merchant) return null;
  const parts = [ctx.country, ctx.merchant, ctx.gtin.replace(/^0+/, ""), ctx.variant || "default", zone, ctx.channel, ctx.seller, ctx.currency, ctx.conditions || "public"].map(norm);
  // Legacy key format is retained; reject ambiguous delimiters and missing components.
  if (parts.some(p => !p || p === "unknown" || p.includes("|")) || !/^\d+$/.test(parts[2]!)) return null;
  return parts.join("|");
}

export type WatchRef = PriceContext & { id: string; userId: string };
export type Collection = { key: string; scope: PricingScope; watchIds: string[] };

/** Regroupe les surveillances en relevés uniques. Partage désactivé : un relevé ne sert que les achats d'un même utilisateur. */
export function planCollections(watches: WatchRef[], config: ScopeConfig) {
  return planCollectionsIterable(watches, config);
}

/** Exact same rules for a bounded-input stream. Retains output IDs, not input objects.
 * Input must be a trusted, complete snapshot; this is not an incremental authorization cache. */
export function planCollectionsIterable(watches: Iterable<WatchRef>, config: ScopeConfig) {
  const shared = sharingEnabled(config);
  let total = 0;
  const groups = new Map<string, Collection>();
  const unplaced: string[] = [];
  for (const w of watches) {
    total++;
    const scope = scopeOf(config, w.merchant);
    const base = collectionKey(w, scope);
    if (!base || (!shared && (!w.userId.trim() || w.userId.includes("|")))) { unplaced.push(w.id); continue; }
    const key = shared ? base : `${base}|user:${w.userId}`;
    let g = groups.get(key);
    if (!g) { g = { key, scope, watchIds: [] }; groups.set(key, g); }
    g.watchIds.push(w.id);
  }
  const placed = total - unplaced.length;
  return { collections: [...groups.values()], unplaced, watches: total, requests: groups.size, saved: placed - groups.size, savedShare: placed ? (placed - groups.size) / placed : 0 };
}

/** Surveillances qu'un relevé peut alimenter : uniquement celles de son propre contexte. */
export function fanOut(plan: { collections: Collection[] }, observedKey: string) {
  return plan.collections.find((c) => c.key === observedKey)?.watchIds ?? [];
}

/** Build once per plan for repeated lookups. Rebuild if collections change. */
export function indexFanOut(plan: { collections: Collection[] }): ReadonlyMap<string, readonly string[]> {
  return new Map(plan.collections.map(c => [c.key, c.watchIds]));
}

// Statut réel d'une surveillance, tel qu'il est montré à l'utilisateur : jamais « active » si aucune vérification ne peut avoir lieu.
export type Monitor = "active" | "drop" | "identifying" | "source_unavailable" | "refresh_failed" | "suspended_credits" | "suspended_policy" | "expired";
export type MonitorFacts = {
  watchStatus: string; watchUntil: string; today: string;
  /** Prix non issu d'un ticket, autorisé et récent pour le même contexte (parcours par prix vérifiés). */
  verifiedSource?: boolean;
  /** Une fiche de l'enseigne au code-barres du produit a déjà donné un prix. */
  hasPrice: boolean; drop: boolean;
  /** Prix relu depuis le début de la fenêtre quotidienne en cours. */
  readInWindow: boolean;
  /** La relecture du jour a été tentée et a échoué. */
  refreshFailed: boolean;
  /** Une source qui connaît ce produit a assez de crédits pour le relire. */
  refreshFunded: boolean;
  /** L'enseigne du ticket a une source de prix branchée. */
  providerAvailable: boolean;
  /** Assez de crédits pour poursuivre l'identification. */
  identificationFunded: boolean;
};
export function monitorStatus(f: MonitorFacts): Monitor {
  if (f.watchStatus === "policy_unknown") return "suspended_policy";
  if (f.watchStatus !== "watching" || f.watchUntil < f.today) return "expired";
  if (f.verifiedSource) return "active";
  if (f.hasPrice) return f.drop ? "drop" : f.readInWindow ? "active" : f.refreshFailed ? "refresh_failed" : f.refreshFunded ? "active" : "suspended_credits";
  if (!f.providerAvailable) return "source_unavailable";
  return f.identificationFunded ? "identifying" : "suspended_credits";
}
/** Faits de surveillance tirés du prix retenu : un prix d'un autre magasin est indicatif, il ne vaut ni relevé local réussi ni surveillance financée. */
export function priceFacts(price: { localized: boolean; latestAt: string; failedAt: string | null; sources: string[]; scope?: string } | null, windowStart: string, canRead: (source: string) => boolean) {
  // Surveillance en ligne : le prix du site est son propre relevé ; il ne vaut jamais relevé d'un magasin.
  const local = !!price && (price.localized || price.scope === "online");
  return { hasPrice: !!price, readInWindow: local && price.latestAt >= windowStart, refreshFailed: !!price?.failedAt && price.failedAt >= windowStart, refreshFunded: local && price.sources.some(canRead) };
}
/** Identification commerciale : acquise par une preuve d'identité, jamais retirée faute de prix récent, de magasin ou de crédits. */
export const isIdentified = (aliasConfirmed: boolean, knownByMerchantRecord: boolean) => aliasConfirmed || knownByMerchantRecord;
export const MONITOR_LABELS: Record<Monitor, string> = {
  active: "Surveillance active", drop: "Baisse détectée", identifying: "Identification en cours", source_unavailable: "Source indisponible",
  refresh_failed: "Actualisation échouée", suspended_credits: "Surveillance suspendue faute de crédits", suspended_policy: "Suspendue — politique inconnue", expired: "Surveillance expirée",
};
/** Autonomie d'un fournisseur : coût d'une vérification complète, consommation mensuelle prévue et jours encore finançables. */
export function creditForecast(balance: number | null, products: number, readCost: number) {
  const refreshCost = products * readCost;
  return { balance, refreshCost, monthlyCost: refreshCost * 30, daysLeft: balance == null ? null : refreshCost > 0 ? Math.floor(balance / refreshCost) : null,
    warning: balance != null && refreshCost > 0 && balance < refreshCost * 3 };
}

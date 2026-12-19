/** Simulations économiques (phase 5) : formules pures, sans appel fournisseur ni écriture. Tous les montants sont en CAD par utilisateur et par mois.
 * Un coût inconnu reste inconnu (null) : il n'est jamais additionné comme zéro, et le plafond n'est alors jamais déclaré respecté. */

export type PlanTier = { name: string; price: number; credits: number; concurrency?: number | null };
/** Modèle d'un connecteur d'enseigne. `null` = non mesuré : aucune extrapolation depuis une autre enseigne. */
export type Connector = { merchant: string; share: number; readCredits: number | null; identCredits: number | null; plans: PlanTier[] | null; freeShare?: number };
export type Scenario = { users: number; tickets: number; products: number; watchDays: number; reuseRate: number; mutualization: number; fx: number; connectors: Connector[];
  /** marginal = prix du crédit au forfait de référence (divisé par le taux d'utilisation) ; purchased = forfaits entiers réellement à acheter pour le volume. */
  billing: "marginal" | "purchased"; referencePlan?: string; utilization?: number;
  aiReadCad: number | null; infraCad: number | null; notificationCad: number | null; otherCad?: number | null; latencySec?: number; ceiling?: number };

/** Achat le moins cher couvrant un volume de crédits avec un seul type de forfait (multiples entiers). */
export function cheapestPurchase(plans: PlanTier[], credits: number) {
  if (credits <= 0 || plans.length === 0) return { plan: null as string | null, count: 0, price: 0, purchased: 0, utilization: null as number | null, concurrency: null as number | null };
  const best = plans.map((p) => { const count = Math.ceil(credits / p.credits); return { plan: p.name as string | null, count, price: count * p.price, purchased: count * p.credits, concurrency: p.concurrency ?? null }; })
    .sort((a, b) => a.price - b.price || a.count - b.count)[0]!;
  return { ...best, utilization: credits / best.purchased };
}

/** Part des relevés évités quand `watched` achats surveillés se répartissent uniformément sur `contexts` contextes commerciaux (hypothèse prudente :
 * la demande réelle est plus concentrée). Prix national : contexts = produits ; prix local : contexts = produits × magasins. */
export function expectedMutualization(watched: number, contexts: number) {
  return watched <= 0 || contexts <= 0 ? 0 : Math.max(0, 1 - (contexts * (1 - Math.exp(-watched / contexts))) / watched);
}

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export function simulate(s: Scenario) {
  const perUser = s.tickets * s.products;
  let watch = 0, ident = 0, unused = 0, covered = 0, credits = 0, readingsPerDay = 0;
  const purchases: { merchant: string; plan: string | null; count: number; utilization: number | null; concurrency: number | null }[] = [];
  for (const c of s.connectors) {
    if (c.readCredits == null || c.identCredits == null || !c.plans?.length) continue;
    covered += c.share;
    const n = s.users * perUser * c.share;
    // Relevés payants du mois = produits × jours de surveillance × (1 − part gratuite) × (1 − part mutualisée).
    const readings = n * s.watchDays * (1 - (c.freeShare ?? 0)) * (1 - s.mutualization);
    const wc = readings * c.readCredits; const ic = n * (1 - s.reuseRate) * c.identCredits;
    credits += wc + ic; readingsPerDay += readings / 30;
    if (s.billing === "marginal") {
      const plan = c.plans.find((p) => p.name === s.referencePlan) ?? c.plans[c.plans.length - 1]!;
      const rate = (plan.price / plan.credits / (s.utilization ?? 1)) * s.fx;
      watch += wc * rate; ident += ic * rate;
      purchases.push({ merchant: c.merchant, plan: plan.name, count: 0, utilization: s.utilization ?? 1, concurrency: plan.concurrency ?? null });
    } else {
      const buy = cheapestPurchase(c.plans, wc + ic); const cad = buy.price * s.fx; const rate = buy.purchased > 0 ? cad / buy.purchased : 0;
      watch += wc * rate; ident += ic * rate; unused += cad - (wc + ic) * rate;
      purchases.push({ merchant: c.merchant, plan: buy.plan, count: buy.count, utilization: buy.utilization, concurrency: buy.concurrency });
    }
  }
  const u = Math.max(1, s.users);
  const parts = { watch: r4(watch / u), identification: r4(ident / u), unusedPlan: r4(unused / u), aiRead: s.aiReadCad, infrastructure: s.infraCad, notifications: s.notificationCad, other: s.otherCad ?? 0 };
  const unknown = [s.aiReadCad == null ? "Lecture des tickets par IA" : null, s.infraCad == null ? "Infrastructure variable" : null, s.notificationCad == null ? "Notifications" : null,
    covered < 0.9999 ? `Connecteurs non mesurés (${Math.round((1 - covered) * 100)} % des achats)` : null].filter((x): x is string => x != null);
  const knownTotal = r4(parts.watch + parts.identification + parts.unusedPlan + (parts.aiRead ?? 0) + (parts.infrastructure ?? 0) + (parts.notifications ?? 0) + parts.other);
  const ceiling = s.ceiling ?? 1;
  // Un total partiel au-dessus du plafond suffit à conclure au dépassement ; en dessous, rien n'est démontré tant qu'un poste est inconnu.
  const verdict = knownTotal > ceiling ? ("exceeds" as const) : unknown.length ? ("not_demonstrated" as const) : ("within" as const);
  const latency = s.latencySec ?? 6.4;
  return { ...parts, knownTotal, unknown, coveredShare: r4(covered), verdict, creditsPerMonth: Math.round(credits), readingsPerDay: Math.round(readingsPerDay), purchases,
    /** Appels simultanés nécessaires pour finir les relevés du jour en 24 h et en 4 h. */
    concurrency24h: Math.ceil((readingsPerDay * latency) / 86_400), concurrency4h: Math.ceil((readingsPerDay * latency) / 14_400) };
}

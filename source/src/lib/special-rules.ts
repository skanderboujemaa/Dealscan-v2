// Règles spéciales de la bibliothèque CA V4 : règles pures (aucune I/O).
// Un fait inconnu, une règle inconnue, ambiguë ou en conflit donne « à confirmer », jamais « admissible ».
import type { PolicyData } from "./policy-schema";

/** Faits de l'achat utiles aux règles spéciales ; null ou absent = inconnu (jamais supposé). */
export type PurchaseFacts = {
  /** Ajustements de prix déjà obtenus sur cet achat (même commande). */
  prior_adjustments?: number | null;
  /** L'acheteur est-il membre du programme de l'enseigne ? */
  member?: boolean | null;
  /** Le produit est-il un article électronique au sens de la politique ? */
  electronics?: boolean | null;
  /** Le produit a-t-il été acheté en solde ? */
  sale_purchase?: boolean | null;
  /** Province ou territoire de l'achat (code à deux lettres, ex. QC). */
  region?: string | null;
};

/** Champs de politique que le moteur sait lire. Tout autre champ est une règle inconnue. */
export const KNOWN_POLICY_KEYS = new Set([
  "id",
  "merchant",
  "country",
  "currency",
  "version",
  "review_date",
  "post_purchase",
  "days",
  "start",
  "channels",
  "own_price",
  "competitor_price",
  "conditions",
  "exclusions",
  "claim",
  "source_urls",
  "notes",
  "policy_status",
  "automatic_eligibility_enabled",
  "price_source_status",
  "perishables",
  "refund_method",
  "price_channels",
  "max_adjustments",
  "member_days",
  "electronics_days",
  "sale_purchase_days",
  "excluded_regions",
  "competitor_days",
  "competitor_window",
  "competitor_bonus_fraction",
  "competitor_conditions",
]);
/** Fenêtres de garantie concurrentielle comprises par le moteur. */
export const KNOWN_COMPETITOR_WINDOWS = new Set(["one_year_calendar"]);

export type SpecialOutcome = {
  /** Motifs qui écartent l'achat (non admissible). */
  blockers: string[];
  /** Motifs qui laissent l'achat « à confirmer ». */
  pending: string[];
};

const DAY_MS = 86_400_000;
/** Jours écoulés entre l'achat et le relevé (dates AAAA-MM-JJ). */
export function elapsedDays(purchaseDate: string, observedOn: string) {
  return Math.round(
    (Date.parse(`${observedOn}T00:00:00Z`) - Date.parse(`${purchaseDate}T00:00:00Z`)) / DAY_MS,
  );
}

/** Garantie concurrentielle distincte (ex. Linen Chest) : ses propres délai et conditions, jamais `days`. */
export const hasSeparateCompetitorGuarantee = (p: PolicyData) =>
  p.competitor_days != null ||
  p.competitor_window != null ||
  p.competitor_bonus_fraction != null ||
  (p.competitor_conditions?.length ?? 0) > 0;

type Window = { days: number; applies: boolean | null; unknown: string };

/**
 * Délai applicable. Une fenêtre spéciale certaine remplace le délai de base ; deux fenêtres certaines différentes
 * sont un conflit (« à confirmer »). Un fait inconnu qui changerait la réponse laisse l'achat « à confirmer ».
 */
function windowOutcome(base: number, windows: Window[], elapsed: number): SpecialOutcome {
  const out: SpecialOutcome = { blockers: [], pending: [] };
  const certain = windows.filter((w) => w.applies === true);
  const limits = new Set(certain.map((w) => w.days));
  if (limits.size > 1) out.pending.push("special_windows_conflict");
  const limit = certain.length ? Math.max(...limits) : base;
  const unknown = windows.filter((w) => w.applies == null);
  if (elapsed > limit) {
    const could = unknown.filter((w) => w.days >= elapsed);
    if (could.length) out.pending.push(...could.map((w) => w.unknown));
    else out.blockers.push("outside_window");
  } else {
    out.pending.push(...unknown.filter((w) => w.days < elapsed).map((w) => w.unknown));
  }
  return out;
}

/**
 * Applique délais (de base, membres, électronique, achat soldé, garantie concurrentielle séparée),
 * nombre d'ajustements, régions exclues, règles inconnues et statut de la fiche.
 * `policy.days` doit être connu (vérifié par l'appelant).
 */
export function applySpecialRules(
  policy: PolicyData,
  f: PurchaseFacts,
  sameMerchant: boolean,
  purchaseDate: string,
  observedOn: string,
): SpecialOutcome {
  const blockers: string[] = [],
    pending: string[] = [];
  const elapsed = elapsedDays(purchaseDate, observedOn);
  const separate = hasSeparateCompetitorGuarantee(policy);

  if (Object.keys(policy).some((k) => !k.startsWith("_") && !KNOWN_POLICY_KEYS.has(k)))
    pending.push("unknown_rule");
  if (policy.policy_status !== "confirmed_scope") pending.push("policy_needs_review");

  if (elapsed <= 0) blockers.push("outside_window");
  else if (!sameMerchant && separate) {
    // Garantie concurrentielle séparée : seul son délai compte ; les fenêtres propre prix ne s'y appliquent pas.
    if (policy.competitor_days == null) pending.push("competitor_window_unknown");
    else if (elapsed > policy.competitor_days) blockers.push("outside_window");
    if (policy.competitor_window != null && !KNOWN_COMPETITOR_WINDOWS.has(policy.competitor_window))
      pending.push("competitor_window_unknown");
    if (policy.competitor_conditions?.length) pending.push("competitor_conditions_to_present");
    if (policy.competitor_bonus_fraction != null) pending.push("competitor_bonus_not_computed");
  } else {
    const windows: Window[] = [];
    if (policy.member_days != null)
      windows.push({
        days: policy.member_days,
        applies: f.member ?? null,
        unknown: "member_status_unknown",
      });
    if (policy.electronics_days != null)
      windows.push({
        days: policy.electronics_days,
        applies: f.electronics ?? null,
        unknown: "electronics_unknown",
      });
    if (policy.sale_purchase_days != null)
      windows.push({
        days: policy.sale_purchase_days,
        applies: f.sale_purchase ?? null,
        unknown: "sale_purchase_unknown",
      });
    const w = windowOutcome(policy.days!, windows, elapsed);
    blockers.push(...w.blockers);
    pending.push(...w.pending);
  }

  // Le nombre d'ajustements limite les ajustements « propre prix » ; la garantie concurrentielle séparée a ses règles.
  if (policy.max_adjustments != null && (sameMerchant || !separate)) {
    const n = f.prior_adjustments;
    if (n == null || !Number.isInteger(n) || n < 0) pending.push("adjustment_count_unknown");
    else if (n >= policy.max_adjustments) blockers.push("max_adjustments_reached");
  }

  if (policy.excluded_regions?.length) {
    const region = f.region?.trim().toUpperCase();
    if (!region) pending.push("region_unknown");
    else if (policy.excluded_regions.map((r) => r.toUpperCase()).includes(region))
      blockers.push("region_excluded");
  }
  return { blockers, pending };
}

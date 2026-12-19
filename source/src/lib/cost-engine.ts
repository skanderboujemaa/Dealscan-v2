/** DealScan Cost Engine : règles pures. Le journal économique est reconstitué à partir des journaux existants (fiches fournisseurs, file des
 * relevés, lectures de tickets) : une opération = une référence unique, donc jamais comptée deux fois. Rien n'est acheté, rien n'est suspendu. */

/** Bucket key for costs with no provider or store; the UI translates it (cost.bucketKey.unattributed). */
export const UNATTRIBUTED = "unattributed";
export type CostStatus = "confirmed" | "estimated" | "unknown";
export type Operation = "ticket_read" | "identification" | "price_watch" | "storage" | "policy" | "notification" | "refund";
export type Plan = { name: string; kind: "recurring" | "trial" | "promo" | "negotiated"; price: number | null; credits: number | null; concurrency?: number | null;
  overage_per_credit?: number | null; valid_from: string; valid_to?: string | null };
export type FxRate = { rate: number; valid_from: string; confirmed: boolean; source?: string };
export type ProviderPricing = { label: string; currency: string; fx_to_cad: number | null; fx_confirmed?: boolean; fx_rates?: FxRate[]; pricing_source?: string; active_plan: string | null; reference_plan: string | null; plans: Plan[] };
export type PricingRegistry = { providers: { [key: string]: ProviderPricing | undefined }; storage_cad_per_gb_month?: number | null };
export type Thresholds = { watch: number; risk: number; ceiling: number };
export const DEFAULT_THRESHOLDS: Thresholds = { watch: 0.8, risk: 0.9, ceiling: 1 };
export const DEFAULT_ASSUMPTIONS = { tickets: 8, products: 10, watch_days: 30, subscription_cad: 3 };

const validAt = (p: Plan, at: string) => p.valid_from <= at.slice(0, 10) && (!p.valid_to || p.valid_to >= at.slice(0, 10));
const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/** Taux de change applicable à une date : chaque taux garde sa date et sa source ; une opération antérieure conserve le taux de son époque. */
export function fxAt(p: ProviderPricing, at: string) {
  const r = [...(p.fx_rates ?? [])].filter((x) => x.valid_from <= at.slice(0, 10)).sort((a, b) => (a.valid_from < b.valid_from ? 1 : -1))[0];
  return r ? { rate: r.rate as number | null, confirmed: r.confirmed, source: r.source ?? null } : { rate: p.fx_to_cad, confirmed: p.fx_confirmed === true, source: null };
}

/** Valeur d'un crédit à une date : ce qui a réellement été payé (0 pour des crédits gratuits) et ce qu'il coûtera au tarif récurrent de référence.
 * Les crédits gratuits ne représentent jamais le coût commercial futur ; un tarif ou un taux de change non confirmé donne une estimation. */
export function creditRate(reg: PricingRegistry | null, provider: string | null, at: string) {
  const p = provider ? reg?.providers[provider] : undefined;
  if (!p) return { paid: null, commercial: null, status: "unknown" as CostStatus };
  const fx = fxAt(p, at);
  const per = (name: string | null) => {
    const plan = p.plans.find((x) => x.name === name && validAt(x, at));
    if (!plan) return null;
    if (plan.kind === "trial") return 0;
    return plan.price != null && plan.credits && fx.rate != null ? (plan.price / plan.credits) * fx.rate : null;
  };
  const paid = per(p.active_plan); const commercial = per(p.reference_plan);
  return { paid, commercial, status: (commercial == null ? "unknown" : fx.confirmed ? "confirmed" : "estimated") as CostStatus };
}

export type CostEntry = { ref: string; at: string; operation: Operation; engine: string; provider: string | null; merchant: string | null; context: string | null;
  credits: number | null; paidCad: number | null; commercialCad: number | null; status: CostStatus; durationMs: number | null; outcome: string; failed: boolean;
  reusedIdentification: boolean; mutualized: boolean; beneficiaries: string[]; receiptIds: string[] };

export type LookupRow = { source: string; key: string; found: boolean; at: string; forGtin: string | null; calls: number | null; creditsTotal: number | null; credits: number | null; durationMs: number | null };
export type TaskRow = { id: string; provider: string; merchant: string; collectionKey: string; itemId: string; gtin: string; status: string; outcome: string | null; cost: number;
  creditsSpent: number | null; durationMs: number | null; watchCount: number; at: string; error: string | null };
export type ReceiptRow = { id: string; userId: string; merchant: string | null; at: string; fileSize: number; aiCalls: number | null; ocrMs: number | null; ocrReused: boolean; aliasReused: number };
export type Beneficiary = { gtin: string; userId: string; receiptId: string };
const RECORDED = ["price_changed", "price_unchanged", "identity_invalidated"];
const sameCode = (a: string | null, b: string | null) => !!a && !!b && a.replace(/^0+/, "") === b.replace(/^0+/, "");

/** Journal économique centralisé, dérivé des journaux existants. Les relevés de la file déjà cumulés dans la fiche du produit sont retirés
 * de la fiche : chaque crédit n'apparaît qu'une fois. */
export function buildLedger(input: { lookups: LookupRow[]; tasks: TaskRow[]; receipts: ReceiptRow[]; beneficiaries: Beneficiary[]; merchantOf: (provider: string) => string | null; pricing: PricingRegistry | null }): CostEntry[] {
  const out = new Map<string, CostEntry>();
  const who = (gtin: string | null) => { const b = input.beneficiaries.filter((x) => sameCode(x.gtin, gtin)); return { beneficiaries: [...new Set(b.map((x) => x.userId))], receiptIds: [...new Set(b.map((x) => x.receiptId))] }; };
  const add = (e: Omit<CostEntry, "paidCad" | "commercialCad" | "status"> & { status?: CostStatus }) => {
    if (out.has(e.ref)) return;
    const rate = creditRate(input.pricing, e.provider, e.at);
    const cad = (r: number | null) => (e.credits == null ? null : e.credits === 0 ? 0 : r == null ? null : round(e.credits * r, 6));
    const status: CostStatus = e.credits == null ? "unknown" : e.credits === 0 ? "confirmed" : e.status === "estimated" && rate.status === "confirmed" ? "estimated" : rate.status;
    out.set(e.ref, { ...e, paidCad: cad(rate.paid), commercialCad: cad(rate.commercial), status });
  };
  for (const r of input.lookups) {
    const kind = r.key.split(":")[0];
    if (kind !== "search" && kind !== "item") continue;
    const calls = Math.max(1, r.calls ?? 1); const total = r.creditsTotal ?? (r.credits ?? 0) * calls;
    const base = { at: r.at, provider: r.source, merchant: input.merchantOf(r.source), context: r.forGtin, durationMs: r.durationMs, reusedIdentification: false, mutualized: false, ...who(r.forGtin) };
    if (kind === "search") { add({ ...base, ref: `lookup:${r.source}:${r.key}`, operation: "identification", engine: "Identification", credits: total, outcome: r.found ? "found" : "not_found", failed: !r.found }); continue; }
    // Fiche produit : le premier appel confirme l'identité, les suivants sont des relevés de surveillance (répartition estimée).
    const perCall = total / calls;
    const queued = input.tasks.filter((t) => t.provider === r.source && `item:${t.itemId}` === r.key && t.status === "done" && RECORDED.includes(t.outcome ?? "")).reduce((n, t) => n + (t.creditsSpent ?? 0), 0);
    add({ ...base, ref: `lookup:${r.source}:${r.key}:identity`, operation: "identification", engine: "Identification", credits: round(perCall), outcome: "confirmed_item", failed: false });
    const refresh = Math.max(0, round(total - perCall - queued));
    if (calls > 1 && refresh > 0) add({ ...base, ref: `lookup:${r.source}:${r.key}:refresh`, operation: "price_watch", engine: "Surveillance (pilote)", credits: refresh, outcome: "price_read", failed: false, status: "estimated" });
  }
  for (const t of input.tasks) {
    if (!["done", "failed", "uncertain"].includes(t.status)) continue;
    const reused = t.outcome === "already_read"; const uncertain = t.status === "uncertain";
    add({ ref: `task:${t.id}`, at: t.at, operation: "price_watch", engine: "Surveillance (file)", provider: t.provider, merchant: t.merchant, context: t.collectionKey,
      // Appel au résultat incertain : le crédit est supposé facturé tant que le solde réel du fournisseur ne dit pas le contraire.
      credits: uncertain ? t.cost : t.creditsSpent ?? 0, durationMs: t.durationMs, outcome: t.outcome ?? t.status, failed: t.status !== "done", reusedIdentification: false,
      mutualized: t.watchCount > 1 || reused, ...who(t.gtin), ...(uncertain ? { status: "estimated" as const } : {}) });
  }
  const rate = input.pricing?.storage_cad_per_gb_month ?? null;
  for (const r of input.receipts) {
    const base = { at: r.at, provider: null, merchant: r.merchant, context: r.id, failed: false, mutualized: false, beneficiaries: [r.userId], receiptIds: [r.id] };
    // Le journal représente le ticket entier : une reprise ne supprime pas la dépense historique.
    // Un compteur absent ne prouve pas une absence d’appel.
    add({ ...base, ref: `receipt:${r.id}:read`, operation: "ticket_read", engine: "Lecture du ticket (IA)", credits: null, durationMs: r.ocrMs, outcome: r.ocrReused ? "reused" : "read", reusedIdentification: r.aliasReused > 0 });
    const storage = rate == null ? null : round((r.fileSize / 1e9) * rate, 6);
    out.set(`receipt:${r.id}:storage`, { ...base, ref: `receipt:${r.id}:storage`, operation: "storage", engine: "Stockage", credits: null, paidCad: storage, commercialCad: storage,
      status: storage == null ? "unknown" : "estimated", durationMs: null, outcome: `${r.fileSize} octets`, reusedIdentification: false });
  }
  return [...out.values()];
}

/** Répartition d'une dépense mutualisée entre ses bénéficiaires réels : la somme des parts vaut toujours la dépense. */
export function allocate(entry: Pick<CostEntry, "commercialCad" | "beneficiaries">) {
  const n = entry.beneficiaries.length;
  if (entry.commercialCad == null || n === 0) return new Map<string, number>();
  return new Map(entry.beneficiaries.map((u) => [u, entry.commercialCad! / n]));
}

type Bucket = { key: string; credits: number; paidCad: number; commercialCad: number; operations: number; unknown: number };
function group(entries: CostEntry[], keyOf: (e: CostEntry) => string | null): Bucket[] {
  const m = new Map<string, Bucket>();
  for (const e of entries) {
    const key = keyOf(e) ?? UNATTRIBUTED;
    const b = m.get(key) ?? { key, credits: 0, paidCad: 0, commercialCad: 0, operations: 0, unknown: 0 };
    b.credits += e.credits ?? 0; b.paidCad += e.paidCad ?? 0; b.commercialCad += e.commercialCad ?? 0; b.operations++; if (e.commercialCad == null) b.unknown++;
    m.set(key, b);
  }
  return [...m.values()].map((b) => ({ ...b, credits: round(b.credits), paidCad: round(b.paidCad), commercialCad: round(b.commercialCad) })).sort((a, b) => b.commercialCad - a.commercialCad || a.key.localeCompare(b.key));
}

export function alertLevel(costPerUser: number | null, t: Thresholds = DEFAULT_THRESHOLDS) {
  if (costPerUser == null) return "unknown" as const;
  return costPerUser >= t.ceiling ? "ceiling" as const : costPerUser >= t.risk ? "risk" as const : costPerUser >= t.watch ? "watch" as const : "ok" as const;
}

/** Synthèse du mois : coûts réels (payés), coûts au tarif commercial de référence, part inconnue toujours signalée. */
export function summarize(entries: CostEntry[], ctx: { month: string; activeUsers: number; identifiedProducts: number; observations: number; tickets: number; thresholds?: Thresholds }) {
  const month = entries.filter((e) => e.at.slice(0, 7) === ctx.month);
  const sum = (list: CostEntry[], f: (e: CostEntry) => number | null) => round(list.reduce((n, e) => n + (f(e) ?? 0), 0));
  const commercial = sum(month, (e) => e.commercialCad);
  const per = (n: number, list = month) => (n > 0 ? round(sum(list, (e) => e.commercialCad) / n) : null);
  const users = new Map<string, number>();
  for (const e of month) for (const [u, v] of allocate(e)) users.set(u, (users.get(u) ?? 0) + v);
  const attributed = round([...users.values()].reduce((a, b) => a + b, 0));
  const perUser = ctx.activeUsers > 0 ? round(commercial / ctx.activeUsers) : null;
  const failures = month.filter((e) => e.failed);
  return {
    month: ctx.month, operations: month.length, credits: sum(month, (e) => e.credits), paidCad: sum(month, (e) => e.paidCad), commercialCad: commercial,
    statuses: { confirmed: month.filter((e) => e.status === "confirmed").length, estimated: month.filter((e) => e.status === "estimated").length, unknown: month.filter((e) => e.status === "unknown").length },
    // Tant qu'une opération a un coût inconnu, le coût par utilisateur est un minimum et non une mesure complète.
    partial: month.some((e) => e.commercialCad == null), perUserMonth: perUser, alert: alertLevel(perUser, ctx.thresholds), attributedCad: attributed, unattributedCad: round(commercial - attributed),
    perTicket: per(ctx.tickets), perIdentifiedProduct: per(ctx.identifiedProducts, month.filter((e) => e.operation === "identification")), perObservation: per(ctx.observations, month.filter((e) => e.operation === "price_watch")),
    byProvider: group(month, (e) => e.provider), byEngine: group(month, (e) => e.engine), byMerchant: group(month, (e) => e.merchant), daily: group(month, (e) => e.at.slice(0, 10)).sort((a, b) => a.key.localeCompare(b.key)),
    failures: { operations: failures.length, credits: sum(failures, (e) => e.credits), commercialCad: sum(failures, (e) => e.commercialCad) },
    avoided: { mutualized: month.filter((e) => e.mutualized).length, reusedIdentifications: month.filter((e) => e.reusedIdentification).length },
  };
}

/** Projection par utilisateur et par mois selon les hypothèses de référence. `sharing` = acheteurs servis par un même relevé (1 = aucune mutualisation). */
export function projectUserCost(a: { tickets: number; products: number; watchDays: number; readCredits: number; identCredits: number; creditCad: number; reuseRate?: number; sharing?: number; otherCad?: number }) {
  const products = a.tickets * a.products;
  const identification = products * (1 - (a.reuseRate ?? 0)) * a.identCredits * a.creditCad;
  const watch = (products * a.watchDays * a.readCredits * a.creditCad) / Math.max(1, a.sharing ?? 1);
  const total = identification + watch + (a.otherCad ?? 0);
  // Mutualisation minimale pour tenir le plafond, à identification inchangée.
  const room = DEFAULT_THRESHOLDS.ceiling - identification - (a.otherCad ?? 0);
  return { identification: round(identification), watch: round(watch), total: round(total), level: alertLevel(total), sharingNeeded: room > 0 ? Math.ceil((products * a.watchDays * a.readCredits * a.creditCad) / room) : null };
}

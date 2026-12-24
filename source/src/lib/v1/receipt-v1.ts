// Tickets V1 : règles pures (aucun réseau, aucune base). Le serveur s'en sert pour décider ; la base enregistre.
// - enseigne reconnue par nom ou alias EXACT (jamais d'approximation) ;
// - une surveillance seulement pour une ligne produit avec SKU et prix unitaire connus (jamais par le nom seul) ;
// - délai calculé à partir de la politique CA V4 ; inconnu = null, affiché « inconnu ».
import type { PolicyData } from "../policy-schema";
import {
  normalizeReceipt,
  type NormalizedReceipt,
  type ReceiptExtraction,
} from "../receipt-engine";
import { recognizeMerchant } from "./merchant-aliases";
import { checkReading, dateProblem, type ReceiptCheck } from "./receipt-checks";

/** Types acceptés par le schéma V1 (HEIC refusé : la base V1 ne l'accepte pas). */
export const V1_RECEIPT_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const;
export const isV1ReceiptType = (t: string) => (V1_RECEIPT_TYPES as readonly string[]).includes(t);

export const SIMULATED_OCR_PROVIDER = "simulated";
export const SIMULATED_OCR_MODEL = "fixture-bestbuy-v1";

const addDays = (isoDay: string, days: number) => {
  const d = new Date(`${isoDay}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Ticket Best Buy FICTIF renvoyé par la lecture simulée, quel que soit le fichier envoyé.
 * Date d'achat = 3 jours avant `today`, pour que la surveillance soit active pendant le test.
 * Produits et SKU inventés (préfixe 9900) : ils ne désignent aucun produit réel.
 */
export function simulatedBestBuyReceipt(today: string): ReceiptExtraction {
  const purchase = addDays(today, -3);
  const line = (
    lineNumber: number,
    kind: "product" | "tax" | "subtotal" | "total",
    description: string,
    sku: string | null,
    quantity: number | null,
    unit: number | null,
    total: number,
  ) => ({
    lineNumber,
    kind,
    description,
    merchantReference: null,
    upc: null,
    ean: null,
    sku,
    quantity,
    unitPriceCents: unit,
    totalPriceCents: total,
  });
  return {
    rawText: [
      "BEST BUY #960 (TICKET FICTIF DE DÉMONSTRATION)",
      `${purchase} 14:32`,
      "TELEVISEUR 4K 55PO DEMO  99000001  499,99",
      "CASQUE SANS FIL DEMO     99000002  199,99",
      "CABLE HDMI 2M DEMO 2 @ 24,99  99000003  49,98",
      "SAC REUTILISABLE                    0,99",
      "SOUS-TOTAL 750,95  TPS 37,55  TVQ 74,91",
      "TOTAL 863,41 $",
    ].join("\n"),
    merchant: { name: "BEST BUY", country: "CA", region: "QC", storeNumber: "960" },
    purchase: { date: purchase, time: "14:32", transactionNumber: "DEMO-0001", currency: "CAD" },
    lines: [
      line(1, "product", "TELEVISEUR 4K 55PO DEMO", "99000001", 1, 49999, 49999),
      line(2, "product", "CASQUE SANS FIL DEMO", "99000002", 1, 19999, 19999),
      line(3, "product", "CABLE HDMI 2M DEMO", "99000003", 2, 2499, 4998),
      line(4, "product", "SAC REUTILISABLE", null, 1, 99, 99),
      line(5, "subtotal", "SOUS-TOTAL", null, null, null, 75095),
      line(6, "tax", "TPS", null, null, null, 3755),
      line(7, "tax", "TVQ", null, null, null, 7491),
      line(8, "total", "TOTAL", null, null, null, 86341),
    ],
    totals: {
      subtotalCents: 75095,
      discountCents: null,
      couponCents: null,
      taxCents: 11246,
      depositCents: null,
      returnCents: null,
      totalCents: 86341,
    },
    warnings: [],
  };
}

export type MerchantRow = { id: string; name: string; aliases: string[] };

const key = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9.]+/g, " ")
    .trim();

/** Enseigne reconnue seulement si le nom lu est exactement son nom ou un de ses alias (casse, accents et ponctuation ignorés). */
export function matchMerchant(
  rawName: string | null,
  merchants: readonly MerchantRow[],
): MerchantRow | null {
  if (!rawName) return null;
  const k = key(rawName);
  if (!k) return null;
  const hits = merchants.filter((m) => [m.name, ...m.aliases].some((a) => key(a) === k));
  return hits.length === 1 ? hits[0]! : null; // deux enseignes possibles = doute = non reconnue
}

export type WatchWindow = {
  /** Date limite retenue pour la surveillance (la plus longue fenêtre encore possible), ou null si inconnue. */
  deadline: string | null;
  baseDays: number | null;
  baseDeadline: string | null;
  memberDays: number | null;
  memberDeadline: string | null;
  /** Motifs « à confirmer » ou « inconnu ». */
  reasons: string[];
};

/**
 * Délai d'ajustement à partir de la politique CA V4.
 * Statut de membre inconnu : on surveille jusqu'au délai membre (le plus long), signalé « à confirmer ».
 * Membre connu « non » : délai de base seulement.
 */
export function watchWindow(
  policy: PolicyData | null,
  purchaseDate: string | null,
  member: boolean | null,
): WatchWindow {
  const none: WatchWindow = {
    deadline: null,
    baseDays: null,
    baseDeadline: null,
    memberDays: null,
    memberDeadline: null,
    reasons: [],
  };
  if (!purchaseDate) return { ...none, reasons: ["purchase_date_unknown"] };
  if (!policy) return { ...none, reasons: ["policy_unknown"] };
  if (policy.post_purchase !== true || policy.start !== "purchase" || policy.days == null)
    return { ...none, reasons: ["policy_window_unknown"] };
  const baseDeadline = addDays(purchaseDate, policy.days);
  const memberDays = policy.member_days ?? null;
  const memberDeadline = memberDays == null ? null : addDays(purchaseDate, memberDays);
  const reasons: string[] = [];
  let deadline = baseDeadline;
  if (memberDeadline && memberDays! > policy.days) {
    if (member === true) deadline = memberDeadline;
    else if (member == null) {
      deadline = memberDeadline;
      reasons.push("member_status_unknown");
    }
  }
  if (policy.policy_status !== "confirmed_scope") reasons.push("policy_needs_review");
  return { deadline, baseDays: policy.days, baseDeadline, memberDays, memberDeadline, reasons };
}

export type PlannedItem = {
  line_number: number;
  raw_description: string;
  sku: string | null;
  quantity: number | null;
  unit_price_cents: number | null;
  total_price_cents: number | null;
  watch: { policy_id: string | null; deadline: string | null } | null;
  /** Pourquoi la ligne n'est pas surveillée (code stable, traduit par l'app). */
  not_watched:
    "sku_missing" | "price_unknown" | "merchant_unknown" | "date_unknown" | "not_a_product" | null;
};

export type ReceiptPlan = {
  status: "completed" | "needs_review";
  failure_code: string | null;
  merchant_id: string | null;
  merchant_name_raw: string | null;
  store_ref: string | null;
  purchase_date: string | null;
  total_cents: number | null;
  currency: string;
  items: PlannedItem[];
  window: WatchWindow;
  /** Contrôles échoués (vide = tout est plausible). Calculés seulement quand le jour de référence est donné. */
  checks: ReceiptCheck[];
};

const validSku = (s: string | null) => (s && /^[0-9]{1,20}$/.test(s) ? s : null);

/** Décide, à partir de la lecture normalisée, l'enseigne, les lignes et les surveillances. */
export function planReceipt(
  normalized: NormalizedReceipt,
  merchants: readonly MerchantRow[],
  policies: ReadonlyMap<string, { id: string; data: PolicyData }>,
  member: boolean | null,
  opts?: { today: string },
): ReceiptPlan {
  // Reconnaissance tolérante (nom normalisé + alias à part), égalité stricte : jamais de devinette.
  const recognition = recognizeMerchant(normalized.merchant.name, merchants);
  const merchant = recognition.status === "recognized" ? recognition.merchant : null;
  const policy = merchant ? (policies.get(merchant.id) ?? null) : null;
  const checks = opts
    ? checkReading(normalized, {
        today: opts.today,
        merchant: { status: recognition.status, name: merchant?.name ?? null },
      })
    : [];
  // Date à vérifier = traitée comme inconnue (jamais une date implausible dans une surveillance).
  const date =
    opts && dateProblem(normalized.purchase.date, opts.today) ? null : normalized.purchase.date;
  const skuFlagged = new Set(checks.filter((c) => c.field === "sku").map((c) => c.lineNumber));
  const window = watchWindow(policy?.data ?? null, date, member);
  const products = normalized.lines.filter((l) => l.kind === "product");
  const items: PlannedItem[] = products.map((l, index) => {
    // SKU à vérifier = non enregistré tant que l'utilisateur ne l'a pas confirmé (produits reconnus par SKU seulement).
    const sku = skuFlagged.has(index + 1) ? null : validSku(l.sku);
    const unit = l.unitPriceCents != null && l.unitPriceCents > 0 ? l.unitPriceCents : null;
    const notWatched: PlannedItem["not_watched"] = !merchant
      ? "merchant_unknown"
      : !date
        ? "date_unknown"
        : !sku
          ? "sku_missing"
          : !unit
            ? "price_unknown"
            : null;
    return {
      line_number: l.lineNumber,
      raw_description: l.description,
      sku,
      quantity: l.quantity,
      unit_price_cents: l.unitPriceCents,
      total_price_cents: l.totalPriceCents,
      watch: notWatched ? null : { policy_id: policy?.id ?? null, deadline: window.deadline },
      not_watched: notWatched,
    };
  });
  // Renumérote les lignes produit à partir de 1 (les lignes taxes/totaux restent dans la lecture brute).
  items.forEach((it, i) => (it.line_number = i + 1));
  const failure = !merchant
    ? recognition.status === "ambiguous"
      ? "merchant_ambiguous"
      : "merchant_unknown"
    : checks.length > 0
      ? "checks_pending"
      : !date
        ? "purchase_date_unknown"
        : !items.some((i) => i.watch)
          ? "nothing_to_watch"
          : null;
  const currency = normalized.purchase.currency ?? "CAD";
  return {
    status: failure ? "needs_review" : "completed",
    failure_code: failure,
    merchant_id: merchant?.id ?? null,
    merchant_name_raw: normalized.merchant.name,
    store_ref: normalized.merchant.storeNumber,
    purchase_date: date,
    total_cents:
      normalized.totals.totalCents != null && normalized.totals.totalCents >= 0
        ? normalized.totals.totalCents
        : null,
    currency: currency === "CAD" ? "CAD" : currency,
    items,
    window,
    checks,
  };
}

/** Lecture simulée complète : ticket fictif → normalisation → plan. */
export function simulatedReading(today: string) {
  const extracted = simulatedBestBuyReceipt(today);
  return { extracted, normalized: normalizeReceipt(extracted) };
}

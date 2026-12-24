// Contrôles après lecture (règles pures). Un contrôle échoué = ticket « à vérifier » ; l'utilisateur ne corrige
// QUE le champ concerné. Date d'achat et SKU sont critiques (fenêtre Price Protect, produits reconnus par SKU) :
// tant qu'ils sont à vérifier, aucune surveillance n'est créée sur eux, et rien n'est corrigé automatiquement.
import type { NormalizedReceipt } from "../receipt-engine";
import { SKU_FORMATS } from "./merchant-aliases";

export const CHECK_FIELDS = ["merchant", "purchase_date", "total", "sku"] as const;
export type CheckField = (typeof CHECK_FIELDS)[number];
export const CHECK_CODES = [
  "merchant_unknown",
  "merchant_ambiguous",
  "date_unreadable",
  "date_future",
  "date_too_old",
  "total_unreadable",
  "total_mismatch",
  "sku_unreadable",
  "sku_format",
] as const;
export type CheckCode = (typeof CHECK_CODES)[number];
export type ReceiptCheck = {
  field: CheckField;
  /** Numéro de la ligne produit (1, 2, …) pour un SKU ; null pour un champ du ticket. */
  lineNumber: number | null;
  code: CheckCode;
  /** Valeur lue, montrée à l'utilisateur pour qu'il la compare au ticket (jamais réutilisée telle quelle). */
  readValue: string | null;
};

/** Une date d'achat de plus de 365 jours n'est pas plausible pour un ajustement de prix. */
export const DATE_MAX_AGE_DAYS = 365;
/** Écart toléré entre total imprimé et articles + taxes − rabais (arrondis par ligne). */
export const TOTAL_TOLERANCE_CENTS = 5;

const dayNumber = (iso: string) =>
  Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86_400_000;

/** Vraie date du calendrier au format AAAA-MM-JJ (2026-02-30 refusée). */
export function isCalendarDate(s: string | null | undefined): s is string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** null = plausible ; sinon le motif. Jour de référence : fuseau America/Toronto, donné par le serveur. */
export function dateProblem(date: string | null | undefined, today: string): CheckCode | null {
  if (!isCalendarDate(date)) return "date_unreadable";
  const age = dayNumber(today) - dayNumber(date);
  if (age < 0) return "date_future";
  if (age > DATE_MAX_AGE_DAYS) return "date_too_old";
  return null;
}

/** null = SKU acceptable ; sinon le motif. SKU absent = pas une erreur (ligne simplement non surveillée). */
export function skuProblem(
  sku: string | null | undefined,
  merchantName: string | null,
): CheckCode | null {
  if (sku == null || sku === "") return null;
  if (!/^[0-9]{1,20}$/.test(sku)) return "sku_unreadable";
  const f = merchantName ? SKU_FORMATS[merchantName] : undefined;
  if (f && !f.pattern.test(sku)) return "sku_format";
  return null;
}

export function totalProblem(n: NormalizedReceipt): CheckCode | null {
  const declared = n.totals.totalCents;
  if (declared == null || declared < 0) return "total_unreadable";
  const diff = n.reconciliation.differenceCents;
  if (diff == null) return "total_unreadable";
  return Math.abs(diff) > TOTAL_TOLERANCE_CENTS ? "total_mismatch" : null;
}

export function checkReading(
  n: NormalizedReceipt,
  opts: {
    today: string;
    merchant: { status: "recognized" | "unknown" | "ambiguous"; name: string | null };
  },
): ReceiptCheck[] {
  const checks: ReceiptCheck[] = [];
  if (opts.merchant.status !== "recognized")
    checks.push({
      field: "merchant",
      lineNumber: null,
      code: opts.merchant.status === "ambiguous" ? "merchant_ambiguous" : "merchant_unknown",
      readValue: n.merchant.name,
    });
  const d = dateProblem(n.purchase.date, opts.today);
  if (d)
    checks.push({ field: "purchase_date", lineNumber: null, code: d, readValue: n.purchase.date });
  const t = totalProblem(n);
  if (t)
    checks.push({
      field: "total",
      lineNumber: null,
      code: t,
      readValue: n.totals.totalCents == null ? null : String(n.totals.totalCents),
    });
  n.lines
    .filter((l) => l.kind === "product")
    .forEach((l, i) => {
      const s = skuProblem(
        l.sku,
        opts.merchant.status === "recognized" ? opts.merchant.name : null,
      );
      if (s) checks.push({ field: "sku", lineNumber: i + 1, code: s, readValue: l.sku });
    });
  return checks;
}

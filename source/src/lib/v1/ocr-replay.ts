// Rejeu de réponses OCR ENREGISTRÉES (fichiers fictifs de data/ocr-fixtures) : aucun appel réseau.
// Sert au banc d'essai (taux de reconnaissance, jetons par ticket) et à la lecture simulée locale.
import { z } from "zod";
import { normalizeReceipt, type ReceiptExtraction } from "../receipt-engine";
import { OcrProviderError, readOcrResponse } from "../receipt-ocr-anthropic";
import { CHECK_CODES } from "./receipt-checks";
import { parseOcrV1, toReceiptExtraction, type OcrParseFailure } from "./ocr-v1-schema";
import { planReceipt, type MerchantRow } from "./receipt-v1";

export const ocrFixtureSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/),
  fictitious: z.literal(true),
  label: z.strictObject({ fr: z.string().min(1), en: z.string().min(1) }),
  recordedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string(),
  expected: z.strictObject({
    parse: z.enum(["ok", "invalid_json", "invalid_schema", "refused"]),
    merchant: z.string().nullable().optional(),
    purchaseDate: z.string().nullable().optional(),
    totalCents: z.number().int().nullable().optional(),
    skus: z.array(z.string()).optional(),
    checks: z.array(z.enum(CHECK_CODES)).optional(),
  }),
  response: z.record(z.string(), z.unknown()),
});
export type OcrFixture = z.infer<typeof ocrFixtureSchema>;

export type TokenUsage = { inputTokens: number | null; outputTokens: number | null };
export type Replay =
  | { ok: true; extraction: ReceiptExtraction; usage: TokenUsage; model: string | null }
  | { ok: false; code: OcrParseFailure | "refused"; usage: TokenUsage; model: string | null };

const usageOf = (response: unknown): TokenUsage => {
  const u = (response as { usage?: { input_tokens?: unknown; output_tokens?: unknown } }).usage;
  const n = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
  return { inputTokens: n(u?.input_tokens), outputTokens: n(u?.output_tokens) };
};

/** Décale une date AAAA-MM-JJ de n jours (rejeu local : la date reste « récente » par rapport à aujourd'hui). */
export const shiftDay = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const dayDiff = (a: string, b: string) =>
  Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/**
 * Lit une réponse enregistrée exactement comme une vraie : refus, troncature ou forme invalide = refus propre.
 * `today` : la date lue est décalée de (today − recordedOn) jours, pour que les écarts (futur, trop ancien) restent les mêmes.
 */
export function replayFixture(f: OcrFixture, today: string = f.recordedOn): Replay {
  const usage = usageOf(f.response);
  let text: string;
  let model: string | null;
  try {
    const read = readOcrResponse(f.response);
    text = read.text;
    model = read.servedModel;
  } catch (e) {
    if (e instanceof OcrProviderError) return { ok: false, code: "refused", usage, model: null };
    throw e;
  }
  const parsed = parseOcrV1(text);
  if (!parsed.ok) return { ok: false, code: parsed.code, usage, model };
  const shift = dayDiff(today, f.recordedOn);
  const reading = parsed.reading;
  const shifted =
    reading.purchaseDate && shift !== 0 && /^\d{4}-\d{2}-\d{2}$/.test(reading.purchaseDate)
      ? { ...reading, purchaseDate: shiftDay(reading.purchaseDate, shift) }
      : reading;
  return { ok: true, extraction: toReceiptExtraction(shifted), usage, model };
}

/** Prix publics du modèle Sonnet par million de jetons (USD), relevés le 2026-11-03 : à reconfirmer avant le test réel. */
export const SONNET_PRICE_USD_PER_MTOK = { input: 2, output: 10 } as const;
export const costUsd = (u: TokenUsage) =>
  u.inputTokens == null || u.outputTokens == null
    ? null
    : (u.inputTokens * SONNET_PRICE_USD_PER_MTOK.input +
        u.outputTokens * SONNET_PRICE_USD_PER_MTOK.output) /
      1_000_000;

export type BenchRow = {
  id: string;
  parse: string;
  merchantOk: boolean | null;
  dateOk: boolean | null;
  totalOk: boolean | null;
  skusOk: boolean | null;
  checksOk: boolean | null;
  pass: boolean;
  usage: TokenUsage;
  /** Phase 8 : le ticket entre dans la file admin « À corriger » (au moins un champ douteux). */
  adminQueue: boolean;
  /** Lignes produit lues et lignes surveillées (0 pour une lecture refusée). */
  productLines: number;
  watchedLines: number;
};
export type BenchReport = {
  rows: BenchRow[];
  total: number;
  passed: number;
  rates: {
    merchant: number;
    date: number;
    total: number;
    sku: number;
    checks: number;
    parse: number;
    /** Phase 8 : part des tickets qui entrent dans la file admin (objectif : le plus bas possible). */
    adminQueue: number;
    /** Phase 8 : part des lignes produit surveillées. */
    watchedLines: number;
  };
  tokens: {
    tickets: number;
    input: number;
    output: number;
    perTicketInput: number;
    perTicketOutput: number;
  };
  costPerTicketUsd: number | null;
};

const rate = (xs: (boolean | null)[]) => {
  const v = xs.filter((x): x is boolean => x !== null);
  return v.length === 0 ? 1 : v.filter(Boolean).length / v.length;
};

/** Banc d'essai : chaque réponse enregistrée est rejouée au jour de son enregistrement et comparée à l'attendu. */
export function runOcrBench(
  fixtures: readonly OcrFixture[],
  merchants: readonly MerchantRow[],
): BenchReport {
  const rows: BenchRow[] = fixtures.map((f) => {
    const r = replayFixture(f);
    const e = f.expected;
    if (!r.ok) {
      const pass = e.parse === r.code;
      return {
        id: f.id,
        parse: r.code,
        merchantOk: null,
        dateOk: null,
        totalOk: null,
        skusOk: null,
        checksOk: null,
        pass,
        usage: r.usage,
        adminQueue: false,
        productLines: 0,
        watchedLines: 0,
      };
    }
    const plan = planReceipt(normalizeReceipt(r.extraction), merchants, new Map(), null, {
      today: f.recordedOn,
    });
    const name = merchants.find((m) => m.id === plan.merchant_id)?.name ?? null;
    const eq = <T>(a: T, b: T | undefined) =>
      b === undefined ? null : JSON.stringify(a) === JSON.stringify(b);
    const row = {
      merchantOk: eq(name, e.merchant),
      dateOk: eq(plan.purchase_date, e.purchaseDate),
      totalOk: eq(plan.total_cents, e.totalCents),
      skusOk: eq(plan.items.map((i) => i.sku).filter(Boolean), e.skus),
      checksOk: eq(
        plan.checks.map((c) => c.code),
        e.checks,
      ),
    };
    const pass = e.parse === "ok" && Object.values(row).every((v) => v !== false);
    return {
      id: f.id,
      parse: "ok",
      ...row,
      pass,
      usage: r.usage,
      adminQueue: plan.checks.length > 0,
      productLines: plan.items.length,
      watchedLines: plan.items.filter((i) => i.watch).length,
    };
  });
  const withTokens = rows.filter(
    (r) => r.usage.inputTokens != null && r.usage.outputTokens != null,
  );
  const input = withTokens.reduce((a, r) => a + r.usage.inputTokens!, 0);
  const output = withTokens.reduce((a, r) => a + r.usage.outputTokens!, 0);
  const n = withTokens.length;
  const per = {
    inputTokens: n ? Math.round(input / n) : null,
    outputTokens: n ? Math.round(output / n) : null,
  };
  return {
    rows,
    total: rows.length,
    passed: rows.filter((r) => r.pass).length,
    rates: {
      merchant: rate(rows.map((r) => r.merchantOk)),
      date: rate(rows.map((r) => r.dateOk)),
      total: rate(rows.map((r) => r.totalOk)),
      sku: rate(rows.map((r) => r.skusOk)),
      checks: rate(rows.map((r) => r.checksOk)),
      parse: rate(rows.map((r) => r.pass || r.parse === "ok")),
      adminQueue: rows.length ? rows.filter((r) => r.adminQueue).length / rows.length : 0,
      watchedLines: (() => {
        const all = rows.reduce((a, r) => a + r.productLines, 0);
        return all ? rows.reduce((a, r) => a + r.watchedLines, 0) / all : 0;
      })(),
    },
    tokens: {
      tickets: n,
      input,
      output,
      perTicketInput: per.inputTokens ?? 0,
      perTicketOutput: per.outputTokens ?? 0,
    },
    costPerTicketUsd: costUsd(per),
  };
}

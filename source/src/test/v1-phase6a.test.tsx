// Phase 6a : OCR prêt pour un vrai test — AUCUN appel réel. Alias d'enseignes, contrôles, schéma strict,
// banc d'essai sur réponses enregistrées fictives, garde-fous du futur test réel, correction d'un seul champ.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const fns = vi.hoisted(() => ({ correct: vi.fn() }));
// Phase 8 : la correction passe par la file ADMIN (l'utilisateur ne corrige plus sa lecture).
vi.mock("@/lib/v1/admin-v1.functions", () => ({ adminCorrectCheckV1: fns.correct }));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleContext } from "@/hooks/use-locale";
import type { Locale } from "@/lib/i18n";
import { fr } from "@/locales/fr";
import { en } from "@/locales/en";
import { normalizeReceipt } from "@/lib/receipt-engine";
import {
  MERCHANT_ALIASES,
  normalizeMerchantName,
  recognizeMerchant,
} from "@/lib/v1/merchant-aliases";
import {
  checkReading,
  dateProblem,
  isCalendarDate,
  skuProblem,
  TOTAL_TOLERANCE_CENTS,
} from "@/lib/v1/receipt-checks";
import { OCR_V1_JSON_SCHEMA, parseOcrV1, toReceiptExtraction } from "@/lib/v1/ocr-v1-schema";
import { OCR_FIXTURES } from "@/lib/v1/ocr-fixtures";
import { costUsd, replayFixture, runOcrBench } from "@/lib/v1/ocr-replay";
import { planReceipt, simulatedReading } from "@/lib/v1/receipt-v1";
import {
  ocrReadiness,
  readReceiptWithAnthropic,
  REAL_OCR_UNLOCKED,
} from "@/lib/v1/ocr-v1-provider.server";
import { analyzeReceiptV1, correctReceiptCheck } from "@/lib/v1/receipts-v1.server";
import { AdminChecksV1, receiptStatusKey } from "@/components/v1/checks-v1";

const read = (p: string) => readFileSync(p, "utf8");
const CA_V4 = "data/policies/DealScan_CA_V4.json";
const library = JSON.parse(read(CA_V4)) as { policies: { merchant: string }[] };
const ALL = library.policies.map((p) => ({
  id: p.merchant,
  name: p.merchant,
  aliases: [] as string[],
}));
const sql = read("db/v1/migrations/0010_v1_ocr_checks.sql");
const rb = read("db/v1/rollback/0010_v1_ocr_checks.sql");
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("store recognition: tolerant normalization, strict comparison, never a guess", () => {
  it("aliases cover exactly the 43 CA V4 stores, kept outside CA V4 (file untouched)", () => {
    expect(library.policies).toHaveLength(43);
    expect(Object.keys(MERCHANT_ALIASES).sort()).toEqual(
      library.policies.map((p) => p.merchant).sort(),
    );
    expect(createHash("sha256").update(readFileSync(CA_V4)).digest("hex")).toMatch(/^8de27ead/);
  });
  it.each([
    ["Best Buy Canada Ltée #960", "BEST BUY"],
    ["BEST-BUY  MAGASIN 960", "BEST BUY"],
    ["Wal-Mart Canada Corp.", "WAL MART"],
    ["THE HOME DEPOT #7001", "HOME DEPOT"],
    ["Léon's", "LEONS"],
    ["RW & Co.", "RW AND CO"],
    ["Little Canadian", "LITTLE CANADIAN"],
    ["#123", null],
  ])("normalizes %s → %s", (raw, out) => expect(normalizeMerchantName(raw)).toBe(out));
  it.each([
    ["BEST BUY CANADA LTD #960", "Best Buy"],
    ["WALMART SUPERCENTRE #3012", "Walmart"],
    ["BUREAU EN GROS", "Staples / Bureau en Gros"],
    ["Staples Canada ULC", "Staples / Bureau en Gros"],
    ["SPORTCHEK #345", "Sport Chek"],
    ["Leon's Furniture Ltd", "Leon’s"],
    ["CARTER'S", "Carter’s"],
    ["GAP FACTORY STORE", "Gap Factory"],
    ["GAP", "Gap"],
    ["Shop Santé", "Shop Santé"],
  ])("%s → %s", (raw, name) => {
    const r = recognizeMerchant(raw, ALL);
    expect(r.status).toBe("recognized");
    expect(r.merchant?.name).toBe(name);
  });
  it.each(["BEST BUY MOBILE", "BESTBY", "DEPANNEUR DU COIN", "", null])("%s → unknown", (raw) =>
    expect(recognizeMerchant(raw, ALL).status).toBe("unknown"),
  );
  it("combined store naming two stores → ambiguous, never chosen", () => {
    const r = recognizeMerchant("TOYS R US BABIES R US", ALL);
    expect(r.status).toBe("ambiguous");
    expect(r.status === "ambiguous" && r.candidates.map((c) => c.name).sort()).toEqual([
      "Babies R Us",
      "Toys R Us",
    ]);
  });
  it("same alias on two stores → ambiguous", () => {
    const two = [...ALL, { id: "x", name: "Autre", aliases: ["BEST BUY"] }];
    expect(recognizeMerchant("BEST BUY", two).status).toBe("ambiguous");
  });
});

describe("checks after reading", () => {
  const today = "2026-12-20";
  it("purchase date: real calendar date, not in the future, not over a year old", () => {
    expect(isCalendarDate("2026-02-30")).toBe(false);
    expect(dateProblem("2026-12-20", today)).toBeNull();
    expect(dateProblem("2025-12-20", today)).toBeNull();
    expect(dateProblem("2025-12-19", today)).toBe("date_too_old");
    expect(dateProblem("2026-12-21", today)).toBe("date_future");
    expect(dateProblem(null, today)).toBe("date_unreadable");
    expect(dateProblem("20/12/2026", today)).toBe("date_unreadable");
  });
  it("SKU: digits only, never auto-corrected; Best Buy format checked when known", () => {
    expect(skuProblem("99OOOOO2", "Best Buy")).toBe("sku_unreadable");
    expect(skuProblem("9900002", "Best Buy")).toBe("sku_format");
    expect(skuProblem("99000002", "Best Buy")).toBeNull();
    expect(skuProblem("9900002", "Walmart")).toBeNull();
    expect(skuProblem(null, "Best Buy")).toBeNull();
  });
  it("total: items + taxes − discounts within a small tolerance", () => {
    expect(TOTAL_TOLERANCE_CENTS).toBe(5);
    const base = simulatedReading(today).normalized;
    const ok = checkReading(base, { today, merchant: { status: "recognized", name: "Best Buy" } });
    expect(ok).toEqual([]);
    const off = normalizeReceipt({
      ...simulatedReading(today).extracted,
      totals: { ...base.totals, totalCents: 86347 },
    });
    off.lines[off.lines.length - 1]!.totalPriceCents = 86347;
    const n = normalizeReceipt({ ...off, lines: off.lines });
    expect(
      checkReading(n, { today, merchant: { status: "recognized", name: "Best Buy" } }).map(
        (c) => c.code,
      ),
    ).toEqual(["total_mismatch"]);
  });
  it("critical fields block surveillance: flagged date or SKU never becomes a watch", () => {
    const f = OCR_FIXTURES.find((x) => x.id === "date-future")!;
    const r = replayFixture(f);
    if (!r.ok) throw new Error("fixture");
    const bb = [{ id: "bb", name: "Best Buy", aliases: [] }];
    const p = planReceipt(normalizeReceipt(r.extraction), bb, new Map(), null, {
      today: f.recordedOn,
    });
    expect(p).toMatchObject({
      status: "needs_review",
      failure_code: "checks_pending",
      purchase_date: null,
    });
    expect(p.items.every((i) => i.watch === null)).toBe(true);
    const s = OCR_FIXTURES.find((x) => x.id === "sku-ocr-confusion")!;
    const rs = replayFixture(s);
    if (!rs.ok) throw new Error("fixture");
    const ps = planReceipt(normalizeReceipt(rs.extraction), bb, new Map(), null, {
      today: s.recordedOn,
    });
    expect(ps.items[0]).toMatchObject({ sku: null, watch: null });
    expect(ps.checks).toEqual([
      { field: "sku", lineNumber: 1, code: "sku_unreadable", readValue: "99OOOOO2" },
    ]);
  });
  it("a total mismatch is flagged but does not block watches (prices are read per line)", () => {
    const f = OCR_FIXTURES.find((x) => x.id === "total-mismatch")!;
    const r = replayFixture(f);
    if (!r.ok) throw new Error("fixture");
    const p = planReceipt(
      normalizeReceipt(r.extraction),
      [{ id: "bb", name: "Best Buy", aliases: [] }],
      new Map(),
      null,
      {
        today: f.recordedOn,
      },
    );
    expect(p.status).toBe("needs_review");
    expect(p.items.filter((i) => i.watch)).toHaveLength(3);
  });
});

describe("structured OCR output: strict schema, clean refusal", () => {
  const good = {
    merchant: { name: "BEST BUY", storeNumber: "960" },
    purchaseDate: "2026-12-17",
    totals: { subtotalCents: 100, discountCents: null, taxCents: 15, totalCents: 115 },
    items: [
      { description: "X", sku: "99000002", quantity: 1, unitPriceCents: 100, totalPriceCents: 100 },
    ],
  };
  it("accepts the exact shape and converts it for the receipt engine", () => {
    const r = parseOcrV1(JSON.stringify(good));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const e = toReceiptExtraction(r.reading);
    expect(e.lines.map((l) => l.kind)).toEqual(["product", "subtotal", "tax", "total"]);
    expect(normalizeReceipt(e).reconciliation.status).toBe("balanced");
  });
  it.each([
    ["not JSON", "Voici le ticket", "invalid_json"],
    ["extra field", JSON.stringify({ ...good, guess: true }), "invalid_schema"],
    [
      "date in another format",
      JSON.stringify({ ...good, purchaseDate: "17/12/2026" }),
      "invalid_schema",
    ],
    [
      "amount as text",
      JSON.stringify({ ...good, totals: { ...good.totals, totalCents: "1,15" } }),
      "invalid_schema",
    ],
    ["no items", JSON.stringify({ ...good, items: [] }), "invalid_schema"],
    [
      "missing field",
      JSON.stringify({ merchant: good.merchant, items: good.items }),
      "invalid_schema",
    ],
  ])("refuses %s", (_n, text, code) => expect(parseOcrV1(text)).toEqual({ ok: false, code }));
  it("the JSON schema forbids extra fields at every level", () => {
    const s = JSON.stringify(OCR_V1_JSON_SCHEMA);
    expect(s.match(/"additionalProperties":false/g)).toHaveLength(4);
  });
});

describe("bench: replay of recorded fictitious responses, no network", () => {
  it("every fixture is fictitious and conforms; the bench reaches 100 %", () => {
    expect(readdirSync("data/ocr-fixtures").filter((f) => f.endsWith(".json"))).toHaveLength(
      OCR_FIXTURES.length,
    );
    expect(OCR_FIXTURES.every((f) => f.fictitious && /FICTIVE/.test(f.note))).toBe(true);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const r = runOcrBench(OCR_FIXTURES, ALL);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.rows.filter((x) => !x.pass).map((x) => x.id)).toEqual([]);
    // Phase 8 : deux indicateurs ajoutés (file admin, lignes surveillées), testés dans v1-phase8.
    expect(r.rates).toMatchObject({ merchant: 1, date: 1, total: 1, sku: 1, checks: 1, parse: 1 });
    expect(r.tokens.tickets).toBe(OCR_FIXTURES.length);
    expect(r.costPerTicketUsd).toBeGreaterThan(0);
  });
  it("refused readings are counted in tokens (a truncated answer is still billed)", () => {
    const t = replayFixture(OCR_FIXTURES.find((f) => f.id === "truncated")!);
    expect(t).toMatchObject({ ok: false, code: "refused", usage: { outputTokens: 16000 } });
    expect(costUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(12);
    expect(costUsd({ inputTokens: null, outputTokens: 1 })).toBeNull();
  });
  it("the bench detects a wrong expectation (it is not a rubber stamp)", () => {
    const f = OCR_FIXTURES.find((x) => x.id === "bestbuy-ok")!;
    const r = runOcrBench([{ ...f, expected: { ...f.expected, totalCents: 1 } }], ALL);
    expect(r.passed).toBe(0);
  });
  it("app replay keeps the same gap from today (dates shifted from the recording day)", () => {
    const f = OCR_FIXTURES.find((x) => x.id === "date-future")!;
    const r = replayFixture(f, "2027-01-01");
    expect(r.ok && r.extraction.purchase.date).toBe("2027-03-14");
  });
  it("the bench script neutralizes fetch and reads CA V4 read-only", () => {
    const s = read("scripts/v1/ocr-bench.ts");
    expect(s).toContain("globalThis.fetch = ");
    expect(s).not.toMatch(/writeFile|ANTHROPIC_API_KEY/);
  });
});

describe("future real test guard-rails (no call in phase 6a)", () => {
  it("simulated by default; Sonnet model; key empty = clear message", () => {
    expect(ocrReadiness({})).toEqual({ ready: true, provider: "simulated", model: null });
    const r = ocrReadiness({ DEALSCAN_V1_OCR_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "  " });
    expect(r).toMatchObject({ ready: false, code: "missing_key", model: "claude-sonnet-5-5" });
    expect(!r.ready && r.message.fr).toContain("source/.env.local");
    expect(!r.ready && r.message.en).toContain("never in the code or the chat");
    expect(ocrReadiness({ DEALSCAN_V1_OCR_PROVIDER: "openai" })).toMatchObject({
      ready: false,
      code: "bad_config",
    });
  });
  it("even with a key, the real reading stays locked in code; nothing is sent", async () => {
    expect(REAL_OCR_UNLOCKED).toBe(false);
    const env = { DEALSCAN_V1_OCR_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "cle-factice-de-test" };
    const r = ocrReadiness(env);
    expect(r).toMatchObject({ ready: false, code: "locked" });
    expect(JSON.stringify(r)).not.toContain("cle-factice");
    const fake = vi.fn();
    await expect(
      readReceiptWithAnthropic(env, fake, { bytes: new ArrayBuffer(4), mimeType: "image/png" }),
    ).rejects.toThrow(/verrouillée/);
    expect(fake).not.toHaveBeenCalled();
  });
  it("the app never simulates in place of a requested real provider", async () => {
    const admin = { from: vi.fn(), rpc: vi.fn() } as never;
    const env = {
      DEALSCAN_V1_SIMULATION: "true",
      SUPABASE_URL: "http://127.0.0.1:54321",
      DEALSCAN_V1_OCR_PROVIDER: "anthropic",
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await analyzeReceiptV1(admin, "r", env)).toBe("ocr_unavailable");
    expect((admin as unknown as { from: ReturnType<typeof vi.fn> }).from).not.toHaveBeenCalled();
    expect(warn.mock.calls[0]?.[0]).toContain("ANTHROPIC_API_KEY vide");
  });
  it("no key in code, example env leaves it empty", () => {
    const ex = read(".env.example");
    expect(ex).toMatch(/^ANTHROPIC_API_KEY=$/m);
    expect(ex).toMatch(/^DEALSCAN_V1_OCR_PROVIDER=$/m);
    for (const f of [
      "src/lib/v1/ocr-v1-provider.server.ts",
      "scripts/v1/ocr-check.ts",
      "scripts/v1/ocr-bench.ts",
    ])
      expect(read(f)).not.toMatch(/sk-ant-|x-api-key"\s*:/);
  });
});

describe("0010 (static)", () => {
  it("guards order, single install; server-only writes; rollback restores 0004 and 0009 bodies", () => {
    expect(sql).toContain("appliquer d''abord 0001 à 0009");
    expect(sql).toContain("0010 déjà appliquée");
    expect(sql).toContain("GRANT SELECT ON public.receipt_checks TO authenticated");
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]* TO authenticated/);
    expect(sql).toContain("ALTER COLUMN ocr_global_daily_limit SET DEFAULT 1");
    expect(sql).toContain("'receipt_checks'");
    expect(sql).toContain("RAISE EXCEPTION 'watch on a field still to verify'");
    expect(rb).toContain("DROP TABLE IF EXISTS public.receipt_checks");
    expect(rb).toContain("SET DEFAULT 0");
    expect(rb).not.toContain("'receipt_checks'");
    expect(rb).toContain("'protection_rewards'");
    expect(read("db/v1/migrations/0004_v1_receipt_analysis.sql")).not.toContain("receipt_checks");
  });
});

describe("server correction of ONE flagged field (value revalidated, browser never trusted)", () => {
  const user = "u1";
  function fakeDb(check: Record<string, unknown>, extra: { merchant_id?: string | null } = {}) {
    const rows: Record<string, unknown> = {
      receipt_checks: [check],
      receipts: {
        id: "r1",
        merchant_id: extra.merchant_id === undefined ? "bb" : extra.merchant_id,
        purchase_date: null,
      },
      receipt_items: [{ id: "i1", sku: "99000002", unit_price_cents: 19999 }],
      merchants: [{ id: "bb", name: "Best Buy", aliases: [] }],
      policies: [],
      profiles: { is_member: null },
    };
    const rpc = vi.fn(async () => ({ data: "saved", error: null }));
    const from = (t: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({
          data: Array.isArray(rows[t]) ? (rows[t] as unknown[])[0] : rows[t],
          error: null,
        }),
        single: async () => ({ data: rows[t], error: null }),
        then: (res: (v: unknown) => unknown) => res({ data: rows[t], error: null }),
      };
      return q;
    };
    return { db: { from, rpc } as never, rpc };
  }
  const now = new Date("2026-12-20T15:00:00Z");
  it("a future date is refused before anything is written", async () => {
    const { db, rpc } = fakeDb({
      id: "c1",
      receipt_id: "r1",
      field: "purchase_date",
      item_id: null,
      resolved_at: null,
    });
    expect(await correctReceiptCheck(db, user, "c1", "2027-01-05", now)).toBe("date_future");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("a valid date creates watches computed by the server", async () => {
    const { db, rpc } = fakeDb({
      id: "c1",
      receipt_id: "r1",
      field: "purchase_date",
      item_id: null,
      resolved_at: null,
    });
    expect(await correctReceiptCheck(db, user, "c1", "2026-12-17", now)).toBe("saved");
    expect(rpc).toHaveBeenCalledWith("v1_correct_receipt_check", {
      p_user: user,
      p_check: "c1",
      p_payload: {
        value: "2026-12-17",
        plan: {
          status: "completed",
          failure_code: null,
          watches: [{ item_id: "i1", policy_id: null, deadline: null }],
        },
      },
    });
  });
  it("SKU: letters refused, Best Buy format enforced; total typed in dollars stored in cents", async () => {
    const sku = fakeDb({
      id: "c2",
      receipt_id: "r1",
      field: "sku",
      item_id: "i1",
      resolved_at: null,
    });
    expect(await correctReceiptCheck(sku.db, user, "c2", "99OOOOO2", now)).toBe("sku_unreadable");
    expect(await correctReceiptCheck(sku.db, user, "c2", "9900002", now)).toBe("sku_format");
    const tot = fakeDb({
      id: "c3",
      receipt_id: "r1",
      field: "total",
      item_id: null,
      resolved_at: null,
    });
    expect(await correctReceiptCheck(tot.db, user, "c3", "863,41 $", now)).toBe("saved");
    expect(
      (tot.rpc.mock.calls[0] as unknown as [string, { p_payload: { value: string } }])[1].p_payload
        .value,
    ).toBe("86341");
    expect(await correctReceiptCheck(tot.db, user, "c3", "12abc", now)).toBe("invalid_value");
  });
  it("merchant: only an existing store id; already fixed = no write", async () => {
    const m = fakeDb(
      { id: "c4", receipt_id: "r1", field: "merchant", item_id: null, resolved_at: null },
      { merchant_id: null },
    );
    expect(await correctReceiptCheck(m.db, user, "c4", "pas-une-enseigne", now)).toBe(
      "invalid_value",
    );
    const done = fakeDb({
      id: "c5",
      receipt_id: "r1",
      field: "total",
      item_id: null,
      resolved_at: "2026-12-20",
    });
    expect(await correctReceiptCheck(done.db, user, "c5", "1", now)).toBe("already_resolved");
    expect(done.rpc).not.toHaveBeenCalled();
  });
});

function wrap(node: ReactNode, locale: Locale = "fr") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>
    </QueryClientProvider>,
  );
}

describe("correction card (admin queue since phase 8): one field at a time, never a full form", () => {
  const checks = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      field: "purchase_date" as const,
      code: "date_future" as const,
      readValue: "2027-03-02",
      line: null,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      field: "sku" as const,
      code: "sku_unreadable" as const,
      readValue: "99OOOOO2",
      line: 2,
    },
  ];
  it("each check shows what was read and a single input (FR)", async () => {
    fns.correct.mockResolvedValue({ status: "saved" });
    wrap(
      <AdminChecksV1
        receiptId="r"
        checks={checks}
        currency="CAD"
        merchantChoices={[]}
        items={[{ line: 2, description: "CASQUE SANS FIL DEMO" }]}
      />,
    );
    expect(screen.getAllByTestId("v1-check-input")).toHaveLength(2);
    const sku = screen.getByTestId("v1-check-sku");
    expect(sku.textContent).toContain("SKU de la ligne 2 à vérifier : CASQUE SANS FIL DEMO");
    expect(sku.textContent).toContain("Lu sur le ticket : 99OOOOO2");
    expect(screen.getByTestId("v1-check-purchase_date").querySelector("input")?.type).toBe("date");
    fireEvent.change(sku.querySelector("input")!, { target: { value: "99000002" } });
    fireEvent.click(sku.querySelector("[data-testid=v1-check-save]")!);
    await waitFor(() =>
      expect(fns.correct).toHaveBeenCalledWith({
        data: { checkId: checks[1]!.id, value: "99000002" },
      }),
    );
  });
  it("store to confirm: a choice among the possible stores (EN)", () => {
    wrap(
      <AdminChecksV1
        receiptId="r"
        checks={[
          {
            id: "c",
            field: "merchant",
            code: "merchant_ambiguous",
            readValue: "TOYS R US BABIES R US",
            line: null,
          },
        ]}
        currency="CAD"
        merchantChoices={[
          { id: "a", name: "Babies R Us" },
          { id: "b", name: "Toys R Us" },
        ]}
        items={[]}
      />,
      "en",
    );
    expect(screen.getByText("Store to confirm")).toBeTruthy();
    expect(screen.getByTestId("v1-check-input").querySelectorAll("option")).toHaveLength(3);
  });
  it("status labels for the user (phase 8): any doubt = simply « receipt received »", () => {
    for (const f of ["merchant_unknown", "merchant_ambiguous", "checks_pending"])
      expect(receiptStatusKey("needs_review", f)).toBe("v1.receiptStatus.received");
    expect(receiptStatusKey("completed", null)).toBe("receiptStatus.completed");
  });
});

describe("phase 6a texts", () => {
  const keys = Object.keys(fr).filter((k) =>
    /^v1\.(check|scan\.fixture|receiptStatus|failure\.(merchant_ambiguous|checks_pending|ocr_invalid))/.test(
      k,
    ),
  );
  it("exist in FR and EN and never say eligible or that money is recovered", () => {
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) {
      const both = `${(fr as Record<string, string>)[k]} ${(en as Record<string, string>)[k]}`;
      expect((en as Record<string, string>)[k], k).toBeTruthy();
      expect(both, k).not.toMatch(/admissible|eligible|récupère votre argent|rembours|refund/i);
    }
  });
});

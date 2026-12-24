// Phase 8 : automatisation + correction côté ADMIN. Simulation locale seulement, aucun appel externe.
import { readFileSync } from "node:fs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const fns = vi.hoisted(() => ({
  queue: vi.fn(),
  ticket: vi.fn(),
  correct: vi.fn(),
  notifs: vi.fn(),
}));
vi.mock("@/lib/v1/prices-v1.functions", () => ({
  listMyNotificationsV1: fns.notifs,
  markNotificationReadV1: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "owner" }, loading: false }) }));
vi.mock("@/lib/v1/admin-v1.functions", () => ({
  listCorrectionQueueV1: fns.queue,
  getCorrectionTicketV1: fns.ticket,
  adminCorrectCheckV1: fns.correct,
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    ...p
  }: {
    children: ReactNode;
    "data-testid"?: string;
    className?: string;
  }) => (
    <a data-testid={p["data-testid"]} className={p.className}>
      {children}
    </a>
  ),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleContext } from "@/hooks/use-locale";
import type { Locale } from "@/lib/i18n";
import { fr } from "@/locales/fr";
import { en } from "@/locales/en";
import { AdminCorrectionsV1 } from "@/components/v1/admin-corrections-v1";
import { V1NotificationList } from "@/components/v1/notifications-v1";
import { inAdminReview, receiptFailureKey, receiptStatusKey } from "@/components/v1/checks-v1";
import { adminCorrectCheck } from "@/lib/v1/receipts-v1.server";
import { notificationKeys, toV1Notification } from "@/lib/v1/notifications-v1";

const read = (f: string) => readFileSync(f, "utf8");
const T = (l: Record<string, string>, k: string) => l[k] ?? "";
function wrap(node: ReactNode, locale: Locale = "fr") {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("A. the user never corrects: a doubtful receipt is simply « received »", () => {
  it("statuses and texts shown to the user are neutral (no question, no promise)", () => {
    for (const f of ["merchant_unknown", "merchant_ambiguous", "checks_pending"]) {
      expect(inAdminReview("needs_review", f)).toBe(true);
      expect(receiptStatusKey("needs_review", f)).toBe("v1.receiptStatus.received");
      expect(receiptFailureKey("needs_review", f)).toBe("v1.failure.in_review");
    }
    expect(receiptFailureKey("failed", "ocr_invalid_response")).toBe(
      "v1.failure.ocr_invalid_response",
    );
    expect(fr["v1.receiptStatus.received"]).toBe("Ticket reçu");
    expect(en["v1.receiptStatus.received"]).toBe("Receipt received");
    expect(fr["v1.failure.in_review"]).toContain("pas encore surveillés");
  });
  it("the receipt screen has no correction form and the user endpoint is gone", () => {
    const ui = read("src/components/v1/receipts-v1.tsx");
    expect(ui).not.toMatch(/ReceiptChecksV1|AdminChecksV1|v1-check-input/);
    const fnsSrc = read("src/lib/v1/receipts-v1.functions.ts");
    expect(fnsSrc).not.toContain("correctReceiptCheckV1");
    expect(fnsSrc).not.toMatch(/readValue|merchantChoices/);
    expect(fnsSrc).toContain('"in_review"');
  });
});

describe("A. admin role: a DB flag, never by default, checked by the server", () => {
  const sql = read("db/v1/migrations/0011_v1_admin_queue_scheduler.sql");
  it("0011: is_admin false by default; admin functions for the server only; guard and rollback", () => {
    expect(sql).toContain("ADD COLUMN is_admin boolean NOT NULL DEFAULT false");
    expect(sql).toContain("v1_correct_receipt_check(uuid,uuid,jsonb)') IS NULL");
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.%s FROM PUBLIC, anon, authenticated/);
    for (const f of ["v1_admin_log_open", "v1_admin_correct_check"])
      expect(sql).toMatch(
        new RegExp(
          `${f}\\(p_admin uuid[\\s\\S]*?is_admin FROM public\\.profiles WHERE id = p_admin\\), false\\) THEN RETURN 'forbidden'`,
        ),
      );
    expect(sql).toContain("'old_value', old_value, 'new_value', p_payload->>'value'");
    expect(sql).toContain("'admin.receipt_opened'");
    const rb = read("db/v1/rollback/0011_v1_admin_queue_scheduler.sql");
    expect(rb).toContain("DROP COLUMN IF EXISTS is_admin");
    expect(rb).toContain("DROP TRIGGER IF EXISTS v1_receipt_check_queued");
  });
  it("every admin server function re-checks the role in the DB (not only a hidden page)", () => {
    const src = read("src/lib/v1/admin-v1.functions.ts");
    for (const f of ["listCorrectionQueueV1", "getCorrectionTicketV1", "adminCorrectCheckV1"])
      expect(src).toMatch(
        new RegExp(`export const ${f} =[\\s\\S]*?requireAdmin\\(context\\.userId\\)`),
      );
    expect(src).not.toMatch(/email|display_name/);
  });
  it("local grant script needs a named account (never by default) and is parameterized", () => {
    const ps = read("scripts/v1/grant-admin-local.ps1");
    expect(ps).toContain("[Parameter(Mandatory = $true)][string]$Email");
    expect(ps).toContain(":'email'");
    expect(read("src/lib/v1/local-seed.ts")).not.toMatch(/is_admin/);
  });
  function fakeDb(isAdmin: boolean) {
    const rpc = vi.fn(async () => ({ data: "saved", error: null }));
    const rows: Record<string, unknown> = {
      profiles: { is_admin: isAdmin, is_member: null },
      receipt_checks: [
        {
          id: "c1",
          receipt_id: "r1",
          user_id: "owner",
          field: "sku",
          item_id: "i1",
          resolved_at: null,
        },
      ],
      receipts: { id: "r1", merchant_id: "bb", purchase_date: "2026-12-17" },
      receipt_items: [{ id: "i1", sku: null, unit_price_cents: 19999 }],
      merchants: [{ id: "bb", name: "Best Buy", aliases: [] }],
      policies: [],
    };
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
  it("a non-admin is refused before anything is read or written", async () => {
    const { db, rpc } = fakeDb(false);
    expect(await adminCorrectCheck(db, "someone", "c1", "99000002", now)).toBe("forbidden");
    expect(rpc).not.toHaveBeenCalled();
  });
  it("an admin: same checks as before, then the admin function with the owner's watches", async () => {
    const { db, rpc } = fakeDb(true);
    expect(await adminCorrectCheck(db, "adm", "c1", "99OOOOO2", now)).toBe("sku_unreadable");
    expect(await adminCorrectCheck(db, "adm", "c1", "9900002", now)).toBe("sku_format");
    expect(rpc).not.toHaveBeenCalled();
    expect(await adminCorrectCheck(db, "adm", "c1", "99000002", now)).toBe("saved");
    expect(rpc).toHaveBeenCalledWith("v1_admin_correct_check", {
      p_admin: "adm",
      p_check: "c1",
      p_payload: {
        value: "99000002",
        plan: {
          status: "completed",
          failure_code: null,
          watches: [{ item_id: "i1", policy_id: null, deadline: null }],
        },
      },
    });
  });
});

describe("A. admin queue screen", () => {
  it("a refused account sees « restricted access » (server answer), nothing else", async () => {
    fns.queue.mockRejectedValue(new Error("admin_only"));
    wrap(<AdminCorrectionsV1 receiptId={null} />);
    await waitFor(() => expect(screen.getByTestId("v1-admin-forbidden")).toBeTruthy());
    expect(screen.getByText("Accès réservé")).toBeTruthy();
  });
  it("lists the waiting receipts with the doubtful fields (EN)", async () => {
    fns.queue.mockResolvedValue({
      items: [
        {
          receiptId: "r1",
          receivedAt: "2026-12-20T15:00:00Z",
          merchantRead: "TOYS R US BABIES R US",
          fields: ["merchant", "sku"],
        },
      ],
    });
    wrap(<AdminCorrectionsV1 receiptId={null} />, "en");
    await waitFor(() => expect(screen.getAllByTestId("v1-admin-queue-item")).toHaveLength(1));
    expect(screen.getByText("Retailer · SKU")).toBeTruthy();
  });
  it("a ticket: photo next to the fields read, one input per doubtful field, « Validate »", async () => {
    fns.ticket.mockResolvedValue({
      id: "r1",
      receivedAt: "2026-12-20T15:00:00Z",
      merchantRead: "BEST BUY #960",
      merchantName: "Best Buy",
      purchaseDate: "2026-12-17",
      storeRef: "960",
      totalCents: 22998,
      photo: {
        url: "http://127.0.0.1:54321/storage/v1/object/sign/receipts/x.png?token=t",
        mimeType: "image/png",
      },
      checks: [{ id: "c1", field: "sku", code: "sku_unreadable", readValue: "99OOOOO2", line: 1 }],
      merchantChoices: [],
      items: [
        { line: 1, description: "CASQUE SANS FIL DEMO", sku: null, quantity: 1, unitCents: 19999 },
      ],
    });
    wrap(<AdminCorrectionsV1 receiptId="r1" />);
    await waitFor(() => expect(screen.getByTestId("v1-admin-ticket")).toBeTruthy());
    expect(
      screen.getByTestId("v1-admin-photo").querySelector("img")?.getAttribute("src"),
    ).toContain("127.0.0.1");
    expect(screen.getAllByTestId("v1-check-input")).toHaveLength(1);
    expect(screen.getByText("Valider")).toBeTruthy();
    expect(screen.getByTestId("v1-admin-fields").textContent).toContain("Enseigne : Best Buy");
  });
});

describe("A. notifications: admin in the app (no email), neutral « ready » for the user", () => {
  it("0011 adds the two kinds; admin notification on queue entry; user only if something is watched", () => {
    const sql = read("db/v1/migrations/0011_v1_admin_queue_scheduler.sql");
    expect(sql).toContain("'admin_review', 'receipt_ready'");
    expect(sql).toContain("AFTER INSERT ON public.receipt_checks");
    expect(sql).toMatch(/r\.status = 'completed' AND watched > 0/);
    expect(sql).not.toMatch(/mail|smtp/i);
  });
  it("maps to translated texts, never a raw value", () => {
    const base = {
      id: "n",
      params: {},
      opportunity_id: null,
      read_at: null,
      created_at: "2026-12-20T00:00:00Z",
    };
    const a = toV1Notification({ ...base, kind: "admin_review", receipt_id: "r1" })!;
    expect(notificationKeys(a).title).toBe("v1.notif.admin_review.title");
    const r = toV1Notification({
      ...base,
      kind: "receipt_ready",
      receipt_id: "r1",
      params: { watched: 2 },
    })!;
    expect(r.watched).toBe(2);
    expect(r.potentialCents).toBeNull();
    expect(
      toV1Notification({
        ...base,
        kind: "receipt_ready",
        receipt_id: "r1",
        params: { watched: "2" },
      })!.watched,
    ).toBeNull();
    expect(fr["v1.notif.receipt_ready.body"]).toContain("à confirmer en magasin");
  });
});

describe("A. privacy (draft) and texts", () => {
  it("the provisional manual-check sentence is in the privacy page, FR and EN, marked as a draft", () => {
    expect(fr["privacy.manualReviewText"]).toContain(
      "Un contrôle manuel d'un ticket peut avoir lieu si la lecture automatique est incertaine.",
    );
    expect(en["privacy.manualReviewText"]).toContain("lawyer");
    expect(read("src/routes/confidentialite.tsx")).toContain(
      '["privacy.manualReviewTitle", "privacy.manualReviewText"]',
    );
  });
  it("phase 8 texts exist in FR and EN and never say eligible or that money is recovered", () => {
    const keys = Object.keys(fr).filter((k) =>
      /^(v1\.admin\.|v1\.notif\.(admin_review|receipt_ready)|v1\.receiptStatus\.received|v1\.failure\.in_review|v1\.notWatched\.in_review|privacy\.manualReview)/.test(
        k,
      ),
    );
    expect(keys.length).toBeGreaterThan(35);
    for (const k of keys) {
      const both = `${T(fr, k)} ${T(en, k)}`;
      expect(T(en, k), k).toBeTruthy();
      expect(both, k).not.toMatch(/admissible|eligible|récupère votre argent|on récupère/i);
    }
  });
});

describe("B. photo help in the scanner (no dependency): too small or too dark = « retake »", () => {
  it("thresholds and luminance", async () => {
    const { assessPhoto, meanLuma, PHOTO_MIN_SHORT_SIDE, PHOTO_MIN_MEAN_LUMA } =
      await import("@/lib/photo-quality");
    expect(assessPhoto({ width: 3000, height: 4000, meanLuma: 180 })).toBe("ok");
    expect(assessPhoto({ width: PHOTO_MIN_SHORT_SIDE - 1, height: 4000, meanLuma: 180 })).toBe(
      "too_small",
    );
    expect(assessPhoto({ width: 3000, height: 4000, meanLuma: PHOTO_MIN_MEAN_LUMA - 1 })).toBe(
      "too_dark",
    );
    expect(assessPhoto({ width: 0, height: 0, meanLuma: 0 })).toBe("ok"); // mesure impossible : aucun faux conseil
    expect(meanLuma([255, 255, 255, 255, 0, 0, 0, 255])).toBeCloseTo(127.5, 1);
  });
  it("measurement returns null where the browser cannot measure (then no advice)", async () => {
    const { measurePhoto } = await import("@/lib/photo-quality");
    expect(await measurePhoto(new Blob(["x"], { type: "image/png" }))).toBeNull();
  });
  it("the scanner shows the advice in V1 only, without blocking the send; no new dependency", () => {
    const src = read("src/components/dealscan/scan-sheet.tsx");
    expect(src).toContain('v1 && quality !== "ok"');
    expect(src).toContain('data-testid="v1-photo-quality"');
    expect(fr["v1.scan.retake"]).toBe("Reprenez la photo");
    expect(en["v1.scan.retake"]).toBe("Retake the photo");
    expect(read("src/lib/photo-quality.ts")).not.toMatch(/^import /m);
  });
});

describe("B. second reading: extension point, disabled by default, nothing called", () => {
  it("only « true » requests it; still locked in code; never runs without a reader", async () => {
    const m = await import("@/lib/v1/ocr-second-pass");
    const check = [
      { field: "sku", lineNumber: 1, code: "sku_unreadable", readValue: "9O" },
    ] as never;
    expect(m.SECOND_PASS_UNLOCKED).toBe(false);
    expect(m.decideSecondPass({}, [])).toEqual({ run: false, reason: "not_needed" });
    expect(m.decideSecondPass({}, check)).toEqual({ run: false, reason: "disabled" });
    expect(m.decideSecondPass({ DEALSCAN_OCR_SECOND_PASS: "false" }, check)).toEqual({
      run: false,
      reason: "disabled",
    });
    expect(m.decideSecondPass({ DEALSCAN_OCR_SECOND_PASS: "yes" }, check)).toEqual({
      run: false,
      reason: "disabled",
    });
    const reader = { model: m.SECOND_PASS_MODEL, read: vi.fn() };
    expect(m.decideSecondPass({ DEALSCAN_OCR_SECOND_PASS: "true" }, check, reader)).toEqual({
      run: false,
      reason: "locked",
    });
    expect(reader.read).not.toHaveBeenCalled();
    expect(read(".env.example")).toContain("DEALSCAN_OCR_SECOND_PASS=false");
    expect(read("src/lib/v1/ocr-second-pass.ts")).not.toMatch(/fetch\(|api\.anthropic/);
  });
});

describe("B. SKU catalog: interface + empty implementation", () => {
  it("never checks, never rejects", async () => {
    const { NO_SKU_CATALOG, verifySkus } = await import("@/lib/v1/sku-catalog");
    expect(await NO_SKU_CATALOG.verify("Best Buy", "99000002")).toBe("not_checked");
    expect(await verifySkus(NO_SKU_CATALOG, "Best Buy", ["1", "2"])).toEqual({
      known: 0,
      unknown_sku: 0,
      not_checked: 2,
    });
  });
});

describe("B. store rules in a separate config file (CA V4 untouched)", () => {
  it("43 stores; Best Buy filled (marked unconfirmed); others unknown = not checked", async () => {
    const { STORE_RULES, skuFormatOf, datePositionOf } = await import("@/lib/v1/store-rules");
    const { MERCHANT_ALIASES, SKU_FORMATS } = await import("@/lib/v1/merchant-aliases");
    expect(Object.keys(STORE_RULES).sort()).toEqual(Object.keys(MERCHANT_ALIASES).sort());
    expect(Object.keys(STORE_RULES)).toHaveLength(43);
    const bb = STORE_RULES["Best Buy"]!;
    expect(bb.skuPattern).toBe("^[0-9]{8}$");
    expect(bb.skuPatternConfirmed).toBe(false);
    expect(datePositionOf("Best Buy")).toBe("header");
    expect(skuFormatOf("Best Buy")?.pattern.test("99000002")).toBe(true);
    for (const [name, r] of Object.entries(STORE_RULES)) {
      if (name === "Best Buy") continue;
      expect(r.skuPattern, name).toBeNull();
      expect(r.datePosition, name).toBeNull();
      expect(skuFormatOf(name), name).toBeNull();
    }
    expect(Object.keys(SKU_FORMATS)).toEqual(["Best Buy"]);
  });
  it("an invalid rules file is refused (strict schema)", async () => {
    const { storeRulesSchema } = await import("@/lib/v1/store-rules");
    expect(
      storeRulesSchema.safeParse({
        _about: "",
        datePositions: [],
        stores: { X: { skuPattern: 1 } },
      }).success,
    ).toBe(false);
    expect(
      storeRulesSchema.safeParse({
        _about: "",
        datePositions: [],
        stores: {
          X: {
            skuPattern: null,
            skuPatternConfirmed: false,
            datePosition: "middle",
            datePositionConfirmed: false,
          },
        },
      }).success,
    ).toBe(false);
  });
});

describe("C. daily task: protected by a secret, disabled by default, simulation only", () => {
  const secret = "s".repeat(32);
  it("disabled unless exactly « true »; secret from the environment (≥ 32 chars); constant-time compare", async () => {
    const { checkSchedulerRequest, schedulerEnabled } =
      await import("@/lib/v1/scheduler-v1.server");
    expect(schedulerEnabled({})).toBe(false);
    expect(schedulerEnabled({ DEALSCAN_SCHEDULER_ENABLED: "false" })).toBe(false);
    expect(schedulerEnabled({ DEALSCAN_SCHEDULER_ENABLED: "1" })).toBe(false);
    expect(checkSchedulerRequest({ DEALSCAN_SCHEDULER_SECRET: secret }, `Bearer ${secret}`)).toBe(
      "disabled",
    );
    const on = { DEALSCAN_SCHEDULER_ENABLED: "true" };
    expect(checkSchedulerRequest(on, `Bearer ${secret}`)).toBe("secret_missing");
    expect(
      checkSchedulerRequest({ ...on, DEALSCAN_SCHEDULER_SECRET: "short" }, "Bearer short"),
    ).toBe("secret_missing");
    const env = { ...on, DEALSCAN_SCHEDULER_SECRET: secret };
    expect(checkSchedulerRequest(env, null)).toBe("unauthorized");
    expect(checkSchedulerRequest(env, secret)).toBe("unauthorized");
    expect(checkSchedulerRequest(env, `Bearer ${secret}x`)).toBe("unauthorized");
    expect(checkSchedulerRequest(env, `Bearer ${secret}`)).toBe("ok");
  });
  it("route: V1 only, refuses when disabled, no secret in the code; .env.example keeps it empty", () => {
    const route = read("src/routes/api/v1/scheduler/daily.ts");
    expect(route).toContain("checkSchedulerRequest(process.env");
    expect(route).toContain('"Scheduler disabled", { status: 503 }');
    expect(route).toContain('"Simulation only", { status: 503 }');
    const ex = read(".env.example");
    expect(ex).toMatch(/^DEALSCAN_SCHEDULER_ENABLED=false$/m);
    expect(ex).toMatch(/^DEALSCAN_SCHEDULER_SECRET=$/m);
    const server = read("src/lib/v1/scheduler-v1.server.ts");
    expect(server).toContain("v1SimulationRefusal(env)");
    expect(server).not.toMatch(/fetch\(|https?:\/\//);
  });
  it("fictitious daily prices; expiry function; run log without personal data; doc for a future scheduler", async () => {
    const { SIMULATED_DAILY_PRICES } = await import("@/lib/v1/simulated-daily-prices");
    expect(Object.keys(SIMULATED_DAILY_PRICES).sort()).toEqual([
      "99000001",
      "99000002",
      "99000003",
    ]);
    expect(JSON.parse(read("data/simulated-prices/daily.json")).fictitious).toBe(true);
    const sql = read("db/v1/migrations/0011_v1_admin_queue_scheduler.sql");
    expect(sql).toMatch(
      /CREATE TABLE public\.scheduler_runs \([\s\S]*?counters jsonb[\s\S]*?errors jsonb/,
    );
    expect(
      sql.slice(
        sql.indexOf("CREATE TABLE public.scheduler_runs"),
        sql.indexOf("CREATE INDEX scheduler_runs_recent"),
      ),
    ).not.toMatch(/user_id/);
    expect(sql).toContain("o.status IN ('to_confirm', 'eligible', 'claim_in_progress')");
    expect(sql).toContain(
      "NOT EXISTS (SELECT 1 FROM public.refund_declarations d WHERE d.opportunity_id = o.id)",
    );
    const doc = read("docs/SCHEDULER.md");
    expect(doc).toContain("pg_cron");
    expect(doc).toContain("NON fait");
  });
  it("the « Run the task now » button lives in the test tools (simulation only)", () => {
    const ui = read("src/components/v1/price-v1.tsx");
    expect(ui).toContain('data-testid="v1-daily-task-run"');
    expect(read("src/components/v1/receipts-v1.tsx")).toMatch(
      /mode\.simulation \? \(\s*<SimulationTools/,
    );
    expect(fr["v1.task.run"]).toBe("Lancer la tâche maintenant");
    expect(en["v1.task.run"]).toBe("Run the task now");
    for (const k of Object.keys(fr).filter((x) => x.startsWith("v1.task.")))
      expect(`${T(fr, k)} ${T(en, k)}`, k).not.toMatch(/admissible|eligible|récupère/i);
  });
});

describe("D. finishing touches", () => {
  it("« Reading complete » badge is green only when everything is fine", async () => {
    const { receiptStatusTone } = await import("@/components/v1/checks-v1");
    expect(receiptStatusTone("completed", null)).toBe("success");
    expect(receiptStatusTone("needs_review", "checks_pending")).toBe("warning");
    expect(receiptStatusTone("completed", "nothing_to_watch")).toBe("warning");
    expect(receiptStatusTone("failed", "ocr_invalid_response")).toBe("warning");
    expect(read("src/components/v1/receipts-v1.tsx")).toContain(
      "STATUS_TONE[receiptStatusTone(r.status, r.failureCode)]",
    );
    expect(fr["receiptStatus.completed"]).toBe("Lecture terminée");
  });
  it("deadline shown once (policy section); each line only says its state; ended watch says so", () => {
    const ui = read("src/components/v1/receipts-v1.tsx");
    expect(ui).not.toContain('t("v1.item.watched", { date');
    expect(ui).toContain('"v1.item.watchEnded"');
    expect(ui).toContain('"v1.detail.watchEnded"');
    expect(fr["v1.item.watchedShort"]).toBe("Surveillé");
    expect(en["v1.detail.watchEnded"]).toBe("Watch ended on {date}");
  });
  it("« Proof added »: a boolean from the server (the file path is never sent)", () => {
    const srv = read("src/lib/v1/receipts-v1.functions.ts");
    expect(srv).toContain("refund_declarations(amount_cents,declared_at,proof_path)");
    expect(srv).toMatch(/proofAdded:\s*\n?\s*opp\.status === "refund_received" &&/);
    expect(srv).not.toMatch(/proofPath:/);
    const wallet = read("src/lib/v1/wallet-v1.functions.ts");
    expect(wallet).toContain('proofAdded: o.status === "refund_received" && !!last?.proof_path');
    expect(wallet).not.toMatch(/proofPath:/);
    expect(fr["v1.proof.added"]).toBe("Preuve ajoutée");
    expect(en["v1.proof.added"]).toBe("Proof added");
  });
  it("bench: % of tickets entering the admin queue and % of watched lines, no network", async () => {
    const { runOcrBench } = await import("@/lib/v1/ocr-replay");
    const { OCR_FIXTURES } = await import("@/lib/v1/ocr-fixtures");
    const { MERCHANT_ALIASES } = await import("@/lib/v1/merchant-aliases");
    const merchants = Object.entries(MERCHANT_ALIASES).map(([name, aliases], i) => ({
      id: `m${i}`,
      name,
      aliases: [...aliases],
    }));
    const spy = vi.spyOn(globalThis, "fetch");
    const r = runOcrBench(OCR_FIXTURES, merchants);
    expect(spy).not.toHaveBeenCalled();
    expect(r.passed).toBe(r.total);
    const queued = r.rows
      .filter((x) => x.adminQueue)
      .map((x) => x.id)
      .sort();
    expect(queued).toEqual([
      "date-future",
      "date-too-old",
      "date-unreadable",
      "merchant-ambiguous",
      "merchant-unknown",
      "sku-bestbuy-format",
      "sku-ocr-confusion",
      "total-mismatch",
    ]);
    expect(r.rates.adminQueue).toBeCloseTo(8 / 17, 5);
    const lines = r.rows.reduce((a, x) => a + x.productLines, 0);
    const watched = r.rows.reduce((a, x) => a + x.watchedLines, 0);
    expect(r.rates.watchedLines).toBeCloseTo(watched / lines, 5);
    expect(r.rows.find((x) => x.id === "invalid-json")).toMatchObject({
      adminQueue: false,
      productLines: 0,
    });
    spy.mockRestore();
  });
});

describe("A. bug report: the owner sees « Receipt ready » in /notifications after the admin correction", () => {
  const item = toV1Notification({
    id: "00000000-0000-4000-8000-000000000001",
    kind: "receipt_ready",
    params: { watched: 1 },
    receipt_id: "00000000-0000-4000-8000-000000000101",
    opportunity_id: null,
    protection_event_id: null,
    read_at: null,
    created_at: "2026-12-24T12:00:00Z",
    watches: null,
    protection_events: null,
  } as never)!;
  for (const [locale, title, body] of [
    ["fr", "Ticket prêt", /articles surveillés : 1.*à confirmer en magasin/],
    ["en", "Receipt ready", /items watched: 1.*confirmed in store/],
  ] as const) {
    it(`renders in ${locale}`, async () => {
      fns.notifs.mockResolvedValue({ items: [item], unread: 1 });
      wrap(<V1NotificationList />, locale);
      await waitFor(() => expect(screen.getByText(title)).toBeTruthy());
      expect(document.body.textContent).toMatch(body);
      expect(document.body.textContent).not.toMatch(/admissible|rembours[ée]|refunded|récupère/i);
    });
  }
});

describe("phase 8 follow-up: a refused reading offers « Retake the photo » in one click", () => {
  it("only for a refused OCR reading, never for receipts in admin review", async () => {
    const { canRetakePhoto } = await import("@/components/v1/checks-v1");
    expect(canRetakePhoto("failed", "ocr_invalid_response")).toBe(true);
    expect(canRetakePhoto("needs_review", "checks_pending")).toBe(false);
    expect(canRetakePhoto("needs_review", "merchant_unknown")).toBe(false);
    expect(canRetakePhoto("completed", null)).toBe(false);
    expect(fr["v1.retake.button"]).toBe("Reprendre la photo");
    expect(en["v1.retake.button"]).toBe("Retake the photo");
  });
  it("the button opens the camera directly (no form), the scan sheet falls back to its choices", () => {
    const ui = read("src/components/v1/receipts-v1.tsx");
    expect(ui).toContain('<ScanSheet open={open} onOpenChange={setOpen} startWith="camera" />');
    expect(ui).toContain("canRetakePhoto(r.status, r.failureCode) ? <RetakePhotoButton />");
    const sheet = read("src/components/dealscan/scan-sheet.tsx");
    expect(sheet).toMatch(/startWith !== "camera"[\s\S]*cameraRef\.current\?\.click\(\)/);
  });
  it("the pre-launch list keeps « reserve the manual task button to the admin »", () => {
    expect(read("docs/DEVELOPMENT_STATUS.md")).toMatch(
      /## Avant le lancement[\s\S]*« Lancer la tâche maintenant »[\s\S]*à l'admin/,
    );
  });
});

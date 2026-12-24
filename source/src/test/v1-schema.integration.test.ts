// Schéma V1 sur une base Supabase locale JETABLE et vide (opt-in). Données entièrement fictives.
// Lancement : DEALSCAN_V1_DB_TEST=1 DEALSCAN_V1_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres bunx vitest run src/test/v1-schema.integration.test.ts
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PriceProvider } from "@/lib/v1/price-provider";
import { runDailyPriceReading } from "@/lib/v1/price-reading.server";
import { supabasePriceReadingStore } from "@/lib/v1/price-reading-store.server";
import {
  adminCorrectCheck,
  analyzeReceiptV1,
  correctReceiptCheck,
} from "@/lib/v1/receipts-v1.server";
import { toV1Notification, V1_NOTIFICATION_SELECT } from "@/lib/v1/notifications-v1";
import { simulatePriceReading } from "@/lib/v1/prices-v1.server";
import { runDailyTask } from "@/lib/v1/scheduler-v1.server";
import { sha256Hex } from "@/lib/receipt-file";
import { answerReminder, declareRefund, walletTotals } from "@/lib/v1/wallet-v1.server";
import { applyMemberStatus } from "@/lib/v1/profile-v1.server";
import { deleteAccount, exportUserData } from "@/lib/v1/privacy.server";
import { acceptPrivacy, hasPrivacyConsent } from "@/lib/v1/consent-v1.server";
import {
  chooseProtect,
  listMyProtect,
  markRewardUsed,
  simulatePriceProtect,
} from "@/lib/v1/protect-v1.server";

const enabled = process.env["DEALSCAN_V1_DB_TEST"] === "1";
const url = process.env["DEALSCAN_V1_DB_URL"] ?? "";
// Optionnel : API locale (PostgREST) pour éprouver le stockage Supabase du relevé de prix. Clé de démo locale, jamais une vraie.
const apiUrl = process.env["DEALSCAN_V1_API_URL"] ?? "";
const serviceKey = process.env["DEALSCAN_V1_SERVICE_KEY"] ?? "";
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const C = "c0000000-0000-4000-8000-00000000000c";

function psql(sql: string, opts: { file?: string; allowError?: boolean } = {}) {
  const args = [
    url,
    "-X",
    "-q",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    ...(opts.file ? ["-f", opts.file] : []),
  ];
  const r = spawnSync("psql", args, { encoding: "utf8", input: opts.file ? "" : sql });
  if (r.status !== 0 && !opts.allowError) throw new Error(r.stderr || "psql failed");
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr };
}
const one = (sql: string) => psql(sql).out;
/** Exécute en tant qu'utilisateur connecté (rôle authenticated + jeton fictif), puis annule. */
const asUser = (sub: string, sql: string) =>
  psql(
    `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claims = '{"sub":"${sub}","role":"authenticated"}';
${sql}; ROLLBACK;`,
    { allowError: true },
  );

function seedUser(id: string, email: string, meta = "{}") {
  one(`INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
       VALUES ('${id}', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', '${email}', 'x', now(), now(), '{}', '${meta}')`);
}
/** Ticket complet fictif : ticket → lecture → ligne → surveillance → prix vu → opportunité → remboursement déclaré → notification. */
function seedChain(
  user: string,
  n: number,
  status: string,
  potential: number,
  declared: number | null,
) {
  const hash = String(n).repeat(64).slice(0, 64);
  return one(`WITH m AS (SELECT id FROM public.merchants WHERE name = 'Test Store'),
    r AS (INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size, merchant_id, purchase_date)
          SELECT '${user}', '${hash}', '${user}/${hash}.png', 'image/png', 10, m.id, current_date - 5 FROM m RETURNING id, merchant_id),
    an AS (INSERT INTO public.receipt_analyses (receipt_id, user_id, provider, extracted) SELECT id, '${user}', 'test', '{}' FROM r RETURNING id, receipt_id),
    it AS (INSERT INTO public.receipt_items (receipt_id, analysis_id, user_id, line_number, raw_description, sku, quantity, unit_price_cents)
           SELECT receipt_id, id, '${user}', 1, 'TEST ITEM', '12345678', 1, 5000 FROM an RETURNING id),
    w AS (INSERT INTO public.watches (user_id, receipt_item_id, merchant_id, purchase_date, paid_unit_cents, quantity, deadline)
          SELECT '${user}', it.id, r.merchant_id, current_date - 5, 5000, 1, current_date + 25 FROM it, r RETURNING id),
    pc AS (INSERT INTO public.price_checks (watch_id, user_id, observed_cents, seen_at, observed_on)
           SELECT id, '${user}', 4000, 'merchant_store', current_date FROM w RETURNING id, watch_id),
    o AS (INSERT INTO public.opportunities (watch_id, user_id, price_check_id, status, potential_cents)
          SELECT watch_id, '${user}', id, '${status}', ${potential} FROM pc RETURNING id),
    d AS (INSERT INTO public.refund_declarations (opportunity_id, user_id, amount_cents)
          SELECT id, '${user}', ${declared ?? 0} FROM o WHERE ${declared === null ? "false" : "true"} RETURNING id)
    INSERT INTO public.notifications (user_id, kind, opportunity_id, dedupe_key)
      SELECT '${user}', 'opportunity', o.id, 'test:' || o.id FROM o RETURNING opportunity_id`);
}
const userRowCount = (user: string) =>
  Number(
    one(`SELECT sum(c) FROM (
    SELECT count(*) c FROM public.profiles WHERE id = '${user}'
    UNION ALL SELECT count(*) FROM public.receipts WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.receipt_analyses WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.receipt_items WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.watches WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.price_checks WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.opportunities WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.refund_declarations WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.notifications WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.ocr_usage WHERE user_id = '${user}'
    UNION ALL SELECT count(*) FROM public.audit_log WHERE actor_id = '${user}') x`),
  );

describe.skipIf(!enabled).sequential("V1 schema — base Supabase locale jetable", () => {
  beforeAll(() => {
    const host = /^postgres(?:ql)?:\/\/[^@]+@([^:/]+)[:/]/.exec(url)?.[1];
    if (host !== "127.0.0.1" && host !== "localhost")
      throw new Error("DEALSCAN_V1_DB_URL doit pointer sur une base locale (127.0.0.1).");
    psql("", { file: "db/v1/migrations/0001_v1_core.sql" });
    psql("", { file: "db/v1/migrations/0002_v1_privacy.sql" });
    psql("", { file: "db/v1/migrations/0003_v1_online_prices.sql" });
    psql("", { file: "db/v1/migrations/0004_v1_receipt_analysis.sql" });
    psql("", { file: "db/v1/migrations/0005_v1_refund_declaration.sql" });
    psql("", { file: "db/v1/migrations/0006_v1_refund_reminder.sql" });
    psql("", { file: "db/v1/migrations/0007_v1_store_only_reminder.sql" });
    psql("", { file: "db/v1/migrations/0008_v1_optional_proof.sql" });
    psql("", { file: "db/v1/migrations/0009_v1_price_protect.sql" });
    psql("", { file: "db/v1/migrations/0010_v1_ocr_checks.sql" });
    psql("", { file: "db/v1/migrations/0011_v1_admin_queue_scheduler.sql" });
    one(`INSERT INTO public.merchants (name, aliases) VALUES ('Test Store', '{TEST STORE INC}')`);
    seedUser(A, "a@example.test");
    seedUser(B, "b@example.test");
  });
  afterAll(() => {
    if (!enabled) return;
    one(`DELETE FROM auth.users WHERE id IN ('${A}', '${B}', '${C}')`);
    psql("", { file: "db/v1/rollback/0011_v1_admin_queue_scheduler.sql" });
    psql("", { file: "db/v1/rollback/0010_v1_ocr_checks.sql" });
    psql("", { file: "db/v1/rollback/0009_v1_price_protect.sql" });
    psql("", { file: "db/v1/rollback/0008_v1_optional_proof.sql" });
    psql("", { file: "db/v1/rollback/0007_v1_store_only_reminder.sql" });
    psql("", { file: "db/v1/rollback/0006_v1_refund_reminder.sql" });
    psql("", { file: "db/v1/rollback/0005_v1_refund_declaration.sql" });
    psql("", { file: "db/v1/rollback/0004_v1_receipt_analysis.sql" });
    psql("", { file: "db/v1/rollback/0003_v1_online_prices.sql" });
    psql("", { file: "db/v1/rollback/0002_v1_privacy.sql" });
    psql("", { file: "db/v1/rollback/0001_v1_core.sql" });
  });

  it("refuses to install twice (base not fresh)", () => {
    const again = psql("", { file: "db/v1/migrations/0001_v1_core.sql", allowError: true });
    expect(again.ok).toBe(false);
    expect(again.err).toContain("base non neuve");
  });

  it("creates the profile at signup", () => {
    expect(one(`SELECT count(*) FROM public.profiles WHERE id IN ('${A}', '${B}')`)).toBe("2");
  });

  it("a user reads only their own rows and cannot write anything", () => {
    seedChain(A, 1, "to_confirm", 1000, null);
    seedChain(B, 2, "to_confirm", 700, null);
    expect(asUser(A, "SELECT count(*) FROM public.receipts").out).toBe("1");
    expect(asUser(A, `SELECT count(*) FROM public.opportunities WHERE user_id = '${B}'`).out).toBe(
      "0",
    );
    expect(asUser(A, "SELECT count(*) FROM public.merchants").out).toBe("1");
    const write = asUser(
      A,
      `INSERT INTO public.price_checks (watch_id, user_id, observed_cents, seen_at, observed_on)
      SELECT id, '${A}', 1, 'merchant_store', current_date FROM public.watches LIMIT 1`,
    );
    expect(write.ok).toBe(false);
    expect(write.err).toMatch(/permission denied/);
    const upd = asUser(A, "UPDATE public.opportunities SET potential_cents = 999999");
    expect(upd.ok).toBe(false);
    const wallet = asUser(A, `SELECT public.v1_wallet('${A}')`);
    expect(wallet.ok).toBe(false);
    const reserve = asUser(A, `SELECT public.v1_reserve_ocr('${A}')`);
    expect(reserve.ok).toBe(false);
    expect(asUser(A, "SELECT count(*) FROM public.ocr_usage").ok).toBe(false);
  });

  it("OCR reservation: 1 per day by default (0010), closed at 0, then global and per-user caps", () => {
    expect(one("SELECT ocr_global_daily_limit FROM public.v1_settings")).toBe("1");
    one("UPDATE public.v1_settings SET ocr_global_daily_limit = 0");
    expect(one(`SELECT public.v1_reserve_ocr('${A}')`)).toBe("global_limit");
    one("UPDATE public.v1_settings SET ocr_global_daily_limit = 4, ocr_user_daily_limit = 2");
    expect(one(`SELECT public.v1_reserve_ocr('${A}')`)).toBe("reserved");
    expect(one(`SELECT public.v1_reserve_ocr('${A}')`)).toBe("reserved");
    expect(one(`SELECT public.v1_reserve_ocr('${A}')`)).toBe("user_limit");
    expect(one(`SELECT public.v1_reserve_ocr('${B}')`)).toBe("reserved");
    expect(one(`SELECT public.v1_reserve_ocr('${B}')`)).toBe("reserved");
    expect(one(`SELECT public.v1_reserve_ocr('${B}')`)).toBe("global_limit");
    one("UPDATE public.v1_settings SET ocr_global_daily_limit = 0, ocr_user_daily_limit = 3");
  });

  it("wallet: exclusive buckets, potential never received, received = latest declared amount", () => {
    seedChain(A, 3, "claim_in_progress", 2500, null);
    const received = seedChain(A, 4, "refund_received", 3000, 1200);
    one(`INSERT INTO public.refund_declarations (opportunity_id, user_id, amount_cents, declared_at)
         VALUES ('${received}', '${A}', 1500, now() + interval '1 minute')`);
    seedChain(A, 5, "not_eligible", 0, null);
    const w = JSON.parse(one(`SELECT public.v1_wallet('${A}')`));
    expect(w).toEqual({
      toConfirmCents: 1000,
      eligibleCents: 0,
      claimInProgressCents: 2500,
      receivedCents: 1500,
      potentialCents: 3500,
      withdrawableCents: 0,
      declaredOnly: true,
    });
    expect(JSON.parse(one(`SELECT public.v1_wallet(NULL)`)).receivedCents).toBe(0);
  });

  it("rejects a price check that is not declared, and a negative amount", () => {
    expect(
      psql(
        `INSERT INTO public.price_checks (watch_id, user_id, observed_cents, seen_at, observed_on, source)
      SELECT id, '${A}', 100, 'merchant_store', current_date, 'verified' FROM public.watches LIMIT 1`,
        { allowError: true },
      ).ok,
    ).toBe(false);
    expect(
      psql(
        `INSERT INTO public.refund_declarations (opportunity_id, user_id, amount_cents)
      SELECT id, '${A}', -1 FROM public.opportunities LIMIT 1`,
        { allowError: true },
      ).ok,
    ).toBe(false);
  });

  it("deleting the account removes every personal row; the audit author becomes NULL", () => {
    one(
      `INSERT INTO public.audit_log (actor_id, action, entity) VALUES ('${A}', 'receipt.created', 'receipt')`,
    );
    expect(userRowCount(A)).toBeGreaterThan(10);
    one(`DELETE FROM auth.users WHERE id = '${A}'`);
    expect(userRowCount(A)).toBe(0);
    expect(
      one(
        "SELECT count(*) FROM public.audit_log WHERE actor_id IS NULL AND action = 'receipt.created'",
      ),
    ).toBe("1");
    expect(userRowCount(B)).toBeGreaterThan(0);
  });

  it("0002: signup consents are stored with the database time; absent means not given", () => {
    seedUser(
      C,
      "c@example.test",
      '{"privacy_accepted": true, "ocr_transfer_accepted": false, "language": "en"}',
    );
    expect(
      one(
        `SELECT language || ',' || (privacy_accepted_at IS NOT NULL) || ',' || (ocr_transfer_accepted_at IS NULL) FROM public.profiles WHERE id = '${C}'`,
      ),
    ).toBe("en,true,true");
    expect(one(`SELECT (privacy_accepted_at IS NULL) FROM public.profiles WHERE id = '${B}'`)).toBe(
      "t",
    );
  });

  it("0002: a receipt is kept until its latest adjustment deadline, then everything is purged (even a claim in progress)", () => {
    const opp = seedChain(C, 6, "claim_in_progress", 900, null);
    one(`UPDATE public.price_checks SET proof_path = '${C}/proof-6.png' WHERE user_id = '${C}'`);
    expect(
      one(
        `SELECT public.v1_receipt_delete_after(id) = current_date + 25 FROM public.receipts WHERE user_id = '${C}'`,
      ),
    ).toBe("t");
    expect(one(`SELECT public.v1_purge_expired_receipts(current_date + 25)`)).toBe("0");
    expect(one(`SELECT public.v1_purge_expired_receipts(current_date + 26)`)).not.toBe("0");
    expect(one(`SELECT count(*) FROM public.opportunities WHERE id = '${opp}'`)).toBe("0");
    expect(userRowCount(C)).toBe(1); // reste le profil
    expect(
      one(
        `SELECT string_agg(bucket || ':' || path, ' ' ORDER BY bucket) FROM public.file_deletions WHERE path LIKE '${C}/%'`,
      ),
    ).toBe(`proofs:${C}/proof-6.png receipts:${C}/${"6".repeat(64)}.png`);
    expect(
      one(
        "SELECT count(*) FROM public.audit_log WHERE action = 'receipts.expired' AND actor_id IS NULL",
      ),
    ).not.toBe("0");
  });

  it("0002: without a known deadline, a receipt is kept 30 days after upload", () => {
    one(
      `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${C}', '${"7".repeat(64)}', '${C}/x.png', 'image/png', 10)`,
    );
    const today = "(now() AT TIME ZONE 'America/Toronto')::date";
    expect(one(`SELECT public.v1_purge_expired_receipts(${today} + 30)`)).toBe("0");
    expect(one(`SELECT public.v1_purge_expired_receipts(${today} + 31)`)).toBe("1");
  });

  it("0002: account deletion queues the files of every deleted receipt and proof", () => {
    seedChain(C, 8, "to_confirm", 100, null);
    one(`DELETE FROM public.file_deletions`);
    one(`DELETE FROM auth.users WHERE id = '${C}'`);
    expect(one(`SELECT count(*) FROM public.file_deletions WHERE path LIKE '${C}/%'`)).toBe("1");
    expect(userRowCount(C)).toBe(0);
  });

  it("0002: export contains every personal table, and nothing for an unknown user", () => {
    seedChain(B, 9, "to_confirm", 300, null);
    const e = JSON.parse(one(`SELECT public.v1_export_user('${B}')`));
    for (const k of [
      "profile",
      "receipts",
      "receipt_analyses",
      "receipt_items",
      "watches",
      "price_checks",
      "opportunities",
      "refund_declarations",
      "notifications",
      "ocr_usage",
      "audit_log",
    ])
      expect(e, k).toHaveProperty(k);
    expect(e.receipts.length).toBeGreaterThan(0);
    expect(e.receipts.every((r: { user_id: string }) => r.user_id === B)).toBe(true);
    expect(one(`SELECT public.v1_export_user(NULL) IS NULL`)).toBe("t");
    expect(asUser(B, `SELECT public.v1_export_user('${B}')`).ok).toBe(false);
    expect(asUser(B, "SELECT count(*) FROM public.file_deletions").ok).toBe(false);
  });
  describe("0003: online price readings", () => {
    const P = "'apify_bestbuy_ca'";
    const reserve = (sku: string, est: number, day = "2027-01-05") =>
      one(`SELECT public.v1_reserve_price_reading(${P}, '${sku}', ${est}, '${day}')`);
    const budget = () =>
      one(
        `SELECT enabled || '|' || spent_cents || '|' || coalesce(stopped_reason, '') FROM public.price_provider_budget WHERE provider = ${P}`,
      );
    const reading = (
      price: number,
    ) => `jsonb_build_object('merchant_id', (SELECT id FROM public.merchants WHERE name = 'Test Store'), 'price_cents', ${price},
      'regular_price_cents', 5000, 'currency', 'CAD', 'province', null, 'sold_by_merchant', true, 'available', true,
      'observed_at', '2027-01-05T15:00:00Z', 'source', '{"provider":"apify_bestbuy_ca"}'::jsonb)`;
    const reset = (cap = 1000, max = 20) => {
      one(`DELETE FROM public.opportunities WHERE online_reading_id IS NOT NULL`);
      one(
        `DELETE FROM public.online_price_readings; DELETE FROM public.price_reading_reservations`,
      );
      one(
        `UPDATE public.price_provider_budget SET enabled = true, spent_cents = 0, stopped_reason = NULL, cap_cents = ${cap}, max_products = ${max}`,
      );
    };

    it("closed by default; caps above 10 $ or 20 products are impossible", () => {
      expect(budget()).toBe("false|0|");
      expect(reserve("12345678", 5)).toBe("disabled");
      expect(
        psql(`UPDATE public.price_provider_budget SET cap_cents = 1001`, { allowError: true }).ok,
      ).toBe(false);
      expect(
        psql(`UPDATE public.price_provider_budget SET max_products = 21`, { allowError: true }).ok,
      ).toBe(false);
    });
    it("one reading per product per day; at most max_products distinct products", () => {
      reset(1000, 2);
      expect(reserve("11111111", 5)).toMatch(/^reserved:/);
      expect(reserve("11111111", 5)).toBe("already_today");
      expect(reserve("11111111", 5, "2027-01-06")).toMatch(/^reserved:/);
      expect(reserve("22222222", 5)).toMatch(/^reserved:/);
      expect(reserve("33333333", 5)).toBe("product_limit");
    });
    it("open estimates count against the cap; reaching it stops the provider automatically", () => {
      reset(10);
      expect(reserve("11111111", 6)).toMatch(/^reserved:/);
      expect(reserve("22222222", 6)).toBe("budget_exhausted");
      expect(budget()).toBe("false|0|budget_cap_reached");
    });
    it("settle charges max(estimate, reported), stores the reading, and stops at the cap", () => {
      reset(10);
      const id = reserve("11111111", 4).slice(9);
      expect(one(`SELECT public.v1_settle_price_reading('${id}', 2, ${reading(4000)})`)).toBe(
        "read",
      );
      expect(budget()).toBe("true|4|");
      expect(one(`SELECT public.v1_settle_price_reading('${id}', 2, ${reading(4000)})`)).toBe(
        "already_settled",
      );
      expect(
        one(
          `SELECT price_cents || '|' || observed_on || '|' || kind FROM public.online_price_readings`,
        ),
      ).toBe("4000|2027-01-05|online_price_observed");
      const id2 = reserve("22222222", 5).slice(9);
      expect(one(`SELECT public.v1_settle_price_reading('${id2}', 9, NULL)`)).toBe("failed");
      expect(budget()).toBe("false|13|budget_cap_reached");
      expect(reserve("33333333", 1)).toBe("disabled");
    });
    it("an opportunity has at most one source; users cannot read or call any of it", () => {
      reset();
      const id = reserve("12345678", 4).slice(9);
      one(`SELECT public.v1_settle_price_reading('${id}', 0, ${reading(4000)})`);
      const pc = one(
        `SELECT price_check_id FROM public.opportunities WHERE user_id = '${B}' LIMIT 1`,
      );
      const rd = one(`SELECT id FROM public.online_price_readings LIMIT 1`);
      expect(
        psql(
          `UPDATE public.opportunities SET online_reading_id = '${rd}' WHERE price_check_id = '${pc}'`,
          { allowError: true },
        ).ok,
      ).toBe(false);
      expect(
        psql(
          `UPDATE public.opportunities SET price_check_id = NULL, online_reading_id = '${rd}' WHERE price_check_id = '${pc}'`,
        ).ok,
      ).toBe(true);
      for (const t of [
        "price_provider_budget",
        "price_reading_reservations",
        "online_price_readings",
      ])
        expect(asUser(B, `SELECT count(*) FROM public.${t}`).ok, t).toBe(false);
      expect(asUser(B, `SELECT public.v1_reserve_price_reading(${P}, '1', 1, NULL)`).ok).toBe(
        false,
      );
      expect(asUser(B, `SELECT public.v1_settle_price_reading('${id}', 0, NULL)`).ok).toBe(false);
    });

    it.skipIf(!apiUrl || !serviceKey)(
      "end to end through PostgREST with a simulated provider: « à confirmer », notification, never twice a day",
      async () => {
        if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(apiUrl))
          throw new Error("DEALSCAN_V1_API_URL doit être local.");
        reset();
        const lib = JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"));
        const bb = JSON.stringify(
          lib.policies.find((x: { id: string }) => x.id === "DPL-CA-BESTBUY"),
        ).replace(/'/g, "''");
        const m = one(
          `INSERT INTO public.merchants (name, aliases) VALUES ('Best Buy', '{BEST BUY}') RETURNING id`,
        );
        const pol = one(
          `INSERT INTO public.policies (external_id, merchant_id, library_version, policy_status, data) VALUES ('DPL-CA-BESTBUY', '${m}', 'test', 'confirmed_scope', '${bb}'::jsonb) RETURNING id`,
        );
        const hash = "e".repeat(64);
        one(`WITH r AS (INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size, merchant_id, purchase_date)
             VALUES ('${B}', '${hash}', '${B}/${hash}.png', 'image/png', 10, '${m}', '2027-01-01') RETURNING id),
        an AS (INSERT INTO public.receipt_analyses (receipt_id, user_id, provider, extracted) SELECT id, '${B}', 'test', '{}' FROM r RETURNING id, receipt_id),
        it AS (INSERT INTO public.receipt_items (receipt_id, analysis_id, user_id, line_number, raw_description, sku, quantity, unit_price_cents)
               SELECT receipt_id, id, '${B}', 1, 'TEST TV', '16547212', 1, 49999 FROM an RETURNING id)
        INSERT INTO public.watches (user_id, receipt_item_id, merchant_id, policy_id, purchase_date, paid_unit_cents, quantity, deadline)
          SELECT '${B}', it.id, '${m}', '${pol}', '2027-01-01', 49999, 1, '2027-01-31' FROM it`);
        let calls = 0;
        const provider: PriceProvider = {
          key: "apify_bestbuy_ca",
          merchantDomain: "bestbuy.ca",
          estimateCents: (n) => 5 + n,
          async read(skus) {
            calls++;
            return {
              runId: "sim",
              reportedCostCents: 1,
              rejected: [],
              readings: skus.map((sku) => ({
                kind: "online_price_observed" as const,
                sku,
                priceCents: 39999,
                regularPriceCents: 49999,
                currency: "CAD" as const,
                province: null,
                soldByMerchant: true,
                available: true,
                observedAt: "2027-01-05T15:00:00.000Z",
                source: { provider: "apify_bestbuy_ca", actor: "sim", runId: "sim", url: null },
              })),
            };
          },
        };
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const store = supabasePriceReadingStore(admin);
        const now = new Date("2027-01-05T15:00:00Z");
        const r1 = await runDailyPriceReading(store, provider, {
          merchantId: m,
          skus: ["16547212"],
          now,
        });
        expect(r1).toMatchObject({ reserved: 1, read: 1, opportunities: 1, stopped: null });
        expect(
          one(
            `SELECT status || '|' || potential_cents || '|' || (price_check_id IS NULL) || '|' || (online_reading_id IS NOT NULL) FROM public.opportunities WHERE user_id = '${B}' AND online_reading_id IS NOT NULL`,
          ),
        ).toBe("to_confirm|10000|true|true");
        expect(
          one(
            `SELECT 'online_price_to_confirm_in_store' = ANY(reasons) FROM public.opportunities WHERE online_reading_id IS NOT NULL`,
          ),
        ).toBe("t");
        expect(
          one(
            `SELECT params->>'source' FROM public.notifications WHERE user_id = '${B}' AND dedupe_key LIKE 'opportunity:%'`,
          ),
        ).toBe("online_price_observed");
        expect(budget()).toBe("true|6|");
        const r2 = await runDailyPriceReading(store, provider, {
          merchantId: m,
          skus: ["16547212"],
          now,
        });
        expect(r2).toMatchObject({ reserved: 0, alreadyToday: 1 });
        expect(calls).toBe(1);
        one(`DELETE FROM public.watches WHERE merchant_id = '${m}'`);
        one(`DELETE FROM public.receipts WHERE merchant_id = '${m}'`);
      },
    );
  });
  describe("0004: atomic receipt analysis", () => {
    const D = "d0000000-0000-4000-8000-00000000000d";
    const bb = () => {
      one(
        `INSERT INTO public.merchants (name, aliases) VALUES ('Best Buy', '{BEST BUY,BESTBUY}') ON CONFLICT (name) DO UPDATE SET aliases = EXCLUDED.aliases`,
      );
      const lib = JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"));
      const data = JSON.stringify(
        lib.policies.find((x: { id: string }) => x.id === "DPL-CA-BESTBUY"),
      ).replace(/'/g, "''");
      one(`INSERT INTO public.policies (external_id, merchant_id, library_version, policy_status, data)
           SELECT 'DPL-CA-BESTBUY', id, 'test', 'confirmed_scope', '${data}'::jsonb FROM public.merchants WHERE name = 'Best Buy' ON CONFLICT (external_id) DO NOTHING`);
      return one(`SELECT id FROM public.merchants WHERE name = 'Best Buy'`);
    };
    const newReceipt = (n: string) => {
      const hash = n.repeat(64).slice(0, 64);
      return one(
        `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${D}', '${hash}', '${D}/${hash}.png', 'image/png', 10) RETURNING id`,
      );
    };
    const payload = (m: string, watchMerchant = true) =>
      JSON.stringify({
        provider: "simulated",
        model: "fixture",
        extracted: { rawText: "x" },
        normalized: null,
        status: "completed",
        failure_code: null,
        merchant_id: watchMerchant ? m : null,
        merchant_name_raw: "BEST BUY",
        store_ref: "960",
        purchase_date: "2027-01-07",
        total_cents: 86341,
        currency: "CAD",
        items: [
          {
            line_number: 1,
            raw_description: "TV DEMO",
            sku: "99000001",
            quantity: 1,
            unit_price_cents: 49999,
            total_price_cents: 49999,
            watch: { policy_id: null, deadline: "2027-03-08" },
          },
          {
            line_number: 2,
            raw_description: "SAC",
            sku: null,
            quantity: 1,
            unit_price_cents: 99,
            total_price_cents: 99,
            watch: null,
          },
        ],
      }).replace(/'/g, "''");
    beforeAll(() => {
      if (enabled) seedUser(D, "d@example.test");
    });

    it("writes analysis, items, watches, receipt fields and audit in one go; never twice", () => {
      const m = bb();
      const r = newReceipt("a");
      expect(one(`SELECT public.v1_save_receipt_analysis('${r}', '${payload(m)}'::jsonb)`)).toBe(
        "saved",
      );
      expect(
        one(
          `SELECT status || '|' || merchant_id || '|' || purchase_date || '|' || total_cents || '|' || attempts FROM public.receipts WHERE id = '${r}'`,
        ),
      ).toBe(`completed|${m}|2027-01-07|86341|1`);
      expect(one(`SELECT count(*) FROM public.receipt_items WHERE receipt_id = '${r}'`)).toBe("2");
      expect(
        one(
          `SELECT string_agg(i.sku || ':' || w.deadline || ':' || w.paid_unit_cents, ',') FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.receipt_id = '${r}'`,
        ),
      ).toBe("99000001:2027-03-08:49999");
      expect(
        one(
          `SELECT details->>'watches' FROM public.audit_log WHERE action = 'receipt.analyzed' AND entity_id = '${r}'`,
        ),
      ).toBe("1");
      expect(one(`SELECT public.v1_save_receipt_analysis('${r}', '${payload(m)}'::jsonb)`)).toBe(
        "already_analyzed",
      );
      expect(one(`SELECT public.v1_save_receipt_analysis(gen_random_uuid(), '{}'::jsonb)`)).toBe(
        "unknown_receipt",
      );
    });
    it("all or nothing: a bad payload leaves no trace", () => {
      const m = bb();
      const r = newReceipt("b");
      expect(
        psql(`SELECT public.v1_save_receipt_analysis('${r}', '${payload(m, false)}'::jsonb)`, {
          allowError: true,
        }).ok,
      ).toBe(false);
      expect(
        one(
          `SELECT status || '|' || (SELECT count(*) FROM public.receipt_analyses WHERE receipt_id = '${r}') || '|' || (SELECT count(*) FROM public.receipt_items WHERE receipt_id = '${r}') FROM public.receipts WHERE id = '${r}'`,
        ),
      ).toBe("pending_analysis|0|0");
    });
    it("the browser cannot call it", () => {
      const r = newReceipt("c");
      expect(asUser(D, `SELECT public.v1_save_receipt_analysis('${r}', '{}'::jsonb)`).ok).toBe(
        false,
      );
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "server: simulated reading only locally; Best Buy recognised, 3 watches until the CA V4 deadline",
      async () => {
        bb();
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const r = newReceipt("e");
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        expect(
          await analyzeReceiptV1(admin, r, { ...env, SUPABASE_URL: "https://x.supabase.co" }),
        ).toBe("ocr_unavailable");
        expect(await analyzeReceiptV1(admin, r, { ...env, DEALSCAN_V1_SIMULATION: "false" })).toBe(
          "ocr_unavailable",
        );
        const now = new Date("2027-01-10T15:00:00Z");
        expect(await analyzeReceiptV1(admin, r, env, now)).toBe("saved");
        expect(await analyzeReceiptV1(admin, r, env, now)).toBe("already_analyzed");
        expect(
          one(
            `SELECT status || '|' || purchase_date || '|' || (merchant_id = (SELECT id FROM public.merchants WHERE name = 'Best Buy')) FROM public.receipts WHERE id = '${r}'`,
          ),
        ).toBe("completed|2027-01-07|true");
        expect(
          one(
            `SELECT string_agg(i.sku || ':' || w.deadline || ':' || (w.policy_id IS NOT NULL), ',' ORDER BY i.line_number) FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.receipt_id = '${r}'`,
          ),
        ).toBe("99000001:2027-03-08:true,99000002:2027-03-08:true,99000003:2027-03-08:true");
        expect(
          one(
            `SELECT count(*) FROM public.receipt_items WHERE receipt_id = '${r}' AND sku IS NULL`,
          ),
        ).toBe("1");
        expect(one(`SELECT provider FROM public.receipt_analyses WHERE receipt_id = '${r}'`)).toBe(
          "simulated",
        );
      },
    );
    afterAll(() => {
      if (enabled) one(`DELETE FROM auth.users WHERE id = '${D}'`);
    });
  });

  describe("phase 3: simulated price reading → opportunity to confirm in store → notification", () => {
    const E = "e0000000-0000-4000-8000-00000000000e";
    const F = "f0000000-0000-4000-8000-00000000000f";
    beforeAll(() => {
      if (!enabled) return;
      seedUser(E, "e@example.test");
      seedUser(F, "f@example.test");
      one(`INSERT INTO public.price_provider_budget (provider, enabled) VALUES ('simulated_local', true)
           ON CONFLICT (provider) DO UPDATE SET enabled = true, spent_cents = 0, stopped_reason = NULL`);
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "local only; one reading per product per day; to_confirm, never eligible; translated notification",
      async () => {
        const merchant = one(`SELECT id FROM public.merchants WHERE name = 'Best Buy'`);
        expect(merchant).not.toBe("");
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date("2027-01-10T15:00:00Z");
        const hash = "f".repeat(64);
        const r = one(
          `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${E}', '${hash}', '${E}/${hash}.png', 'image/png', 10) RETURNING id`,
        );
        expect(await analyzeReceiptV1(admin, r, env, now)).toBe("saved");
        const item = one(
          `SELECT id FROM public.receipt_items WHERE receipt_id = '${r}' AND sku = '99000001'`,
        );
        const bag = one(
          `SELECT id FROM public.receipt_items WHERE receipt_id = '${r}' AND sku IS NULL`,
        );
        const watchOf = `(SELECT id FROM public.watches WHERE receipt_item_id = '${item}')`;
        const input = { itemId: item, priceCents: 44999, dayOffset: 0 };

        expect(
          await simulatePriceReading(
            admin,
            E,
            input,
            { ...env, SUPABASE_URL: "https://x.supabase.co" },
            now,
          ),
        ).toEqual({ status: "simulation_disabled" });
        expect(await simulatePriceReading(admin, F, input, env, now)).toEqual({
          status: "not_watched",
        });
        expect(await simulatePriceReading(admin, E, { ...input, itemId: bag }, env, now)).toEqual({
          status: "not_watched",
        });
        expect(
          one(
            `SELECT count(*) FROM public.online_price_readings WHERE provider = 'simulated_local'`,
          ),
        ).toBe("0");

        expect(await simulatePriceReading(admin, E, input, env, now)).toEqual({
          status: "done",
          day: "2027-01-10",
          read: true,
          alreadyToday: false,
          stopped: null,
          opportunity: true,
        });
        expect(
          one(
            `SELECT status || '|' || potential_cents || '|' || (online_reading_id IS NOT NULL) || '|' || (price_check_id IS NULL) || '|' || ('online_price_to_confirm_in_store' = ANY(reasons)) FROM public.opportunities WHERE watch_id = ${watchOf}`,
          ),
        ).toBe("to_confirm|5000|true|true|true");
        expect(
          one(
            `SELECT count(*) FROM public.opportunities WHERE user_id = '${E}' AND status = 'eligible'`,
          ),
        ).toBe("0");

        // Un seul relevé par produit et par jour : le second ne crée rien.
        expect(
          await simulatePriceReading(admin, E, { ...input, priceCents: 100 }, env, now),
        ).toMatchObject({
          status: "done",
          read: false,
          alreadyToday: true,
          opportunity: false,
        });
        // Le lendemain, un prix plus bas met à jour l'opportunité et ajoute une notification.
        expect(
          await simulatePriceReading(
            admin,
            E,
            { ...input, priceCents: 39999, dayOffset: 1 },
            env,
            now,
          ),
        ).toMatchObject({ status: "done", day: "2027-01-11", read: true, opportunity: true });
        expect(
          one(`SELECT potential_cents FROM public.opportunities WHERE watch_id = ${watchOf}`),
        ).toBe("10000");
        expect(
          one(
            `SELECT string_agg(kind || ':' || (params->>'potentialCents') || ':' || (params->>'source'), ',' ORDER BY created_at, params->>'potentialCents') FROM public.notifications WHERE user_id = '${E}'`,
          ),
        ).toBe("opportunity:5000:online_price_observed,opportunity:10000:online_price_observed");
        expect(
          one(
            `SELECT spent_cents FROM public.price_provider_budget WHERE provider = 'simulated_local'`,
          ),
        ).toBe("2");
        expect(
          one(
            `SELECT count(*) FROM public.audit_log WHERE action = 'price.simulated' AND actor_id = '${E}'`,
          ),
        ).toBe("3");

        // Le client lit ses opportunités et notifications, jamais les relevés ; il ne peut rien écrire.
        expect(asUser(E, `SELECT count(*) FROM public.notifications`).out).toBe("2");
        expect(asUser(F, `SELECT count(*) FROM public.notifications`).out).toBe("0");
        expect(asUser(E, `SELECT count(*) FROM public.online_price_readings`).ok).toBe(false);
        expect(asUser(E, `UPDATE public.notifications SET read_at = now()`).out).not.toMatch(
          /UPDATE [1-9]/,
        );

        // Lecture comme l'app : codes connus, texte de la ligne et lien vers le ticket.
        const { data, error } = await admin
          .from("notifications")
          .select(V1_NOTIFICATION_SELECT)
          .eq("user_id", E)
          .order("created_at", { ascending: false });
        expect(error).toBeNull();
        const items = (data ?? []).map((x) => toV1Notification(x as never));
        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({ kind: "opportunity", receiptId: r, read: false });
        expect(items.map((n) => n?.potentialCents).sort()).toEqual([10000, 5000]);
        expect(items[0]?.item).toBeTruthy();
      },
    );
    afterAll(() => {
      if (enabled) one(`DELETE FROM auth.users WHERE id IN ('${E}', '${F}')`);
    });
  });

  describe("phase 4: refund declared by the client, with proof; wallet", () => {
    const G = "a1000000-0000-4000-8000-0000000000a1";
    const H = "a2000000-0000-4000-8000-0000000000a2";
    beforeAll(() => {
      if (!enabled) return;
      seedUser(G, "g@example.test");
      seedUser(H, "h@example.test");
      one(`INSERT INTO public.price_provider_budget (provider, enabled) VALUES ('simulated_local', true)
           ON CONFLICT (provider) DO UPDATE SET enabled = true, stopped_reason = NULL`);
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "refusal, received with a verified proof; wallet counts declared amounts only",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date("2027-01-10T15:00:00Z");
        const hash = "1".repeat(64);
        const r = one(
          `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${G}', '${hash}', '${G}/${hash}.png', 'image/png', 10) RETURNING id`,
        );
        expect(await analyzeReceiptV1(admin, r, env, now)).toBe("saved");
        const item = one(
          `SELECT id FROM public.receipt_items WHERE receipt_id = '${r}' AND sku = '99000001'`,
        );
        expect(
          await simulatePriceReading(
            admin,
            G,
            { itemId: item, priceCents: 44999, dayOffset: 5 },
            env,
            now,
          ),
        ).toMatchObject({ status: "done", opportunity: true });
        const opp = one(
          `SELECT o.id FROM public.opportunities o JOIN public.watches w ON w.id = o.watch_id WHERE w.receipt_item_id = '${item}'`,
        );
        const wallet = async () => walletTotals(admin, G);
        expect(await wallet()).toMatchObject({
          toConfirmCents: 5000,
          receivedCents: 0,
          withdrawableCents: 0,
        });

        // Le navigateur ne peut pas appeler la fonction ; un autre client ne voit pas l'opportunité.
        expect(
          asUser(G, `SELECT public.v1_declare_refund('${G}', '${opp}', 'rejected', NULL, NULL)`).ok,
        ).toBe(false);
        expect(await declareRefund(admin, H, { opportunityId: opp, status: "rejected" })).toBe(
          "unknown_opportunity",
        );
        // Remboursement en magasin uniquement : plus de « demande faite » (le serveur la refuse).
        expect(
          await declareRefund(admin, G, {
            opportunityId: opp,
            status: "claim_in_progress" as never,
          }),
        ).toBe("invalid_status");
        expect(await wallet()).toMatchObject({
          toConfirmCents: 5000,
          claimInProgressCents: 0,
          receivedCents: 0,
        });

        // Preuve : déposée dans le dossier du client, revérifiée par le serveur.
        const bytes = new TextEncoder().encode("recu-remboursement-fictif-g").buffer;
        const proof = { hash: await sha256Hex(bytes), mime: "image/png", size: bytes.byteLength };
        const base = { opportunityId: opp, status: "refund_received" as const };
        // Preuve facultative (0008) : le montant suffit, toujours plafonné au prix payé.
        expect(await declareRefund(admin, G, { ...base, amountCents: 50000 })).toBe(
          "amount_too_high",
        );
        expect(await declareRefund(admin, G, { ...base, amountCents: 4000 })).toBe("saved");
        expect(await declareRefund(admin, G, { ...base, amountCents: 4000 })).toBe("unchanged");
        expect((await wallet()).receivedCents).toBe(4000);
        // Une preuve annoncée mais absente ou différente est refusée.
        expect(await declareRefund(admin, G, { ...base, amountCents: 4000, proof })).toBe(
          "proof_invalid",
        );
        const path = `${G}/${opp}/${proof.hash}.png`;
        const up = await admin.storage
          .from("proofs")
          .upload(path, new Uint8Array(bytes), { contentType: "image/png" });
        expect(up.error).toBeNull();
        expect(
          await declareRefund(admin, G, {
            ...base,
            amountCents: 4000,
            proof: { ...proof, size: 3 },
          }),
        ).toBe("proof_invalid");
        expect(await declareRefund(admin, G, { ...base, amountCents: 50000, proof })).toBe(
          "amount_too_high",
        );
        expect(await declareRefund(admin, G, { ...base, amountCents: 4000, proof })).toBe("saved");
        expect(await declareRefund(admin, G, { ...base, amountCents: 4000, proof })).toBe(
          "unchanged",
        );
        // Même montant sans nouvelle preuve : rien ne change, la preuve déjà déposée reste attachée.
        expect(await declareRefund(admin, G, { ...base, amountCents: 4000 })).toBe("unchanged");
        expect(await wallet()).toMatchObject({
          toConfirmCents: 0,
          claimInProgressCents: 0,
          receivedCents: 4000,
          potentialCents: 0,
          withdrawableCents: 0,
        });
        // Correction : le dernier montant déclaré fait foi.
        expect(await declareRefund(admin, G, { ...base, amountCents: 4500, proof })).toBe("saved");
        expect((await wallet()).receivedCents).toBe(4500);
        expect(
          one(
            `SELECT public.v1_declare_refund('${G}', '${opp}', 'refund_received', 100, '${H}/${opp}/${"a".repeat(64)}.png')`,
          ),
        ).toBe("proof_invalid");
        expect(
          one(
            `SELECT count(*) FROM public.audit_log WHERE action = 'refund.declared' AND actor_id = '${G}'`,
          ),
        ).toBe("3");
        expect(
          one(
            `SELECT string_agg(amount_cents || ':' || coalesce(proof_path, 'sans'), ',' ORDER BY declared_at) FROM public.refund_declarations WHERE user_id = '${G}'`,
          ),
        ).toBe(`4000:sans,4000:${path},4500:${path}`);

        // Un nouveau relevé ne touche jamais un remboursement déclaré.
        await simulatePriceReading(
          admin,
          G,
          { itemId: item, priceCents: 100, dayOffset: 6 },
          env,
          now,
        );
        expect(
          one(
            `SELECT status || ':' || potential_cents FROM public.opportunities WHERE id = '${opp}'`,
          ),
        ).toBe("refund_received:5000");
        // Le client lit ses déclarations, jamais celles des autres.
        expect(asUser(G, `SELECT count(*) FROM public.refund_declarations`).out).toBe("3");
        expect(asUser(H, `SELECT count(*) FROM public.refund_declarations`).out).toBe("0");

        // Suppression du ticket : la preuve part dans la file d'effacement.
        one(`DELETE FROM public.receipts WHERE id = '${r}'`);
        expect(
          one(
            `SELECT count(*) FROM public.file_deletions WHERE bucket = 'proofs' AND path = '${path}'`,
          ),
        ).toBe("1");
        await admin.storage.from("proofs").remove([path]);
        one(`DELETE FROM public.file_deletions WHERE bucket = 'proofs' AND path = '${path}'`);
      },
      30_000,
    );
    afterAll(() => {
      if (enabled) one(`DELETE FROM auth.users WHERE id IN ('${G}', '${H}')`);
    });
  });

  describe("phase 4b: in-app refund reminder (0006) and membership asked once", () => {
    const K = "a3000000-0000-4000-8000-0000000000a3";
    beforeAll(() => {
      if (!enabled) return;
      seedUser(K, "k@example.test");
      one(`INSERT INTO public.price_provider_budget (provider, enabled) VALUES ('simulated_local', true)
           ON CONFLICT (provider) DO UPDATE SET enabled = true, stopped_reason = NULL`);
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "reminder only after 1 day of 'request made', once, cleared by the next declaration; windows follow membership",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date("2027-01-10T15:00:00Z");
        const hash = "2".repeat(64);
        const r = one(
          `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${K}', '${hash}', '${K}/${hash}.png', 'image/png', 10) RETURNING id`,
        );
        expect(await analyzeReceiptV1(admin, r, env, now)).toBe("saved");
        const deadlines = () =>
          one(
            `SELECT string_agg(w.deadline::text, ',' ORDER BY i.line_number) FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.receipt_id = '${r}'`,
          );
        expect(deadlines()).toBe("2027-03-08,2027-03-08,2027-03-08");

        // Statut de membre : demandé une fois, appliqué à toutes les surveillances actives.
        expect(await applyMemberStatus(admin, K, "no")).toEqual({
          member: "no",
          watchesUpdated: 3,
        });
        expect(one(`SELECT is_member FROM public.profiles WHERE id = '${K}'`)).toBe("f");
        expect(deadlines()).toBe("2027-02-06,2027-02-06,2027-02-06");
        expect(await applyMemberStatus(admin, K, "yes")).toMatchObject({ watchesUpdated: 3 });
        expect(deadlines()).toBe("2027-03-08,2027-03-08,2027-03-08");
        expect(await applyMemberStatus(admin, K, "unknown")).toMatchObject({ watchesUpdated: 0 });
        expect(
          one(`SELECT coalesce(is_member::text, 'null') FROM public.profiles WHERE id = '${K}'`),
        ).toBe("null");
        expect(
          one(
            `SELECT count(*) FROM public.audit_log WHERE action = 'profile.member_status' AND actor_id = '${K}'`,
          ),
        ).toBe("3");

        const item = one(
          `SELECT id FROM public.receipt_items WHERE receipt_id = '${r}' AND sku = '99000001'`,
        );
        expect(
          await simulatePriceReading(
            admin,
            K,
            { itemId: item, priceCents: 44999, dayOffset: 8 },
            env,
            now,
          ),
        ).toMatchObject({ status: "done", opportunity: true });
        const opp = one(
          `SELECT o.id FROM public.opportunities o JOIN public.watches w ON w.id = o.watch_id WHERE w.receipt_item_id = '${item}'`,
        );
        const remind = async () => {
          const { data, error } = await admin.rpc("v1_refund_reminders", { p_user: K });
          expect(error).toBeNull();
          return data;
        };
        const reminders = () =>
          one(
            `SELECT count(*) FROM public.notifications WHERE opportunity_id = '${opp}' AND kind = 'refund_reminder'`,
          );
        const age = (sqlWhere: string, interval: string) =>
          one(
            `UPDATE public.notifications SET created_at = now() - interval '${interval}' WHERE ${sqlWhere}`,
          );
        expect(await remind()).toBe(0); // la notification de baisse possible a moins d'un jour
        age(`opportunity_id = '${opp}' AND kind = 'opportunity'`, "25 hours");
        one(`UPDATE public.profiles SET notifications_enabled = false WHERE id = '${K}'`);
        expect(await remind()).toBe(0); // notifications coupées par le client
        one(`UPDATE public.profiles SET notifications_enabled = true WHERE id = '${K}'`);
        expect(await remind()).toBe(1);
        expect(await remind()).toBe(0); // un seul premier rappel
        expect(asUser(K, `SELECT public.v1_refund_reminders('${K}')`).ok).toBe(false);
        expect(
          asUser(K, `SELECT public.v1_answer_reminder('${K}', gen_random_uuid(), 'yes')`).ok,
        ).toBe(false);

        const { data, error } = await admin
          .from("notifications")
          .select(V1_NOTIFICATION_SELECT)
          .eq("user_id", K)
          .eq("kind", "refund_reminder");
        expect(error).toBeNull();
        const n = (data ?? []).map((x) => toV1Notification(x as never));
        expect(n).toHaveLength(1);
        expect(n[0]).toMatchObject({
          kind: "refund_reminder",
          opportunityId: opp,
          receiptId: r,
          read: false,
        });
        const first = n[0]!.id;

        // « Pas encore » : un seul rappel de plus, 3 jours après la réponse, puis plus rien.
        expect(
          await answerReminder(admin, "a3000000-0000-4000-8000-0000000000ff", {
            notificationId: first,
            answer: "not_yet",
          }),
        ).toEqual({ status: "unknown_reminder" });
        expect(
          await answerReminder(admin, K, { notificationId: first, answer: "not_yet" }),
        ).toEqual({ status: "saved" });
        expect(await answerReminder(admin, K, { notificationId: first, answer: "yes" })).toEqual({
          status: "already_answered",
        });
        expect(await remind()).toBe(0); // moins de 3 jours
        one(
          `UPDATE public.notifications SET params = params || jsonb_build_object('answered_at', now() - interval '73 hours') WHERE id = '${first}'`,
        );
        expect(await remind()).toBe(1);
        expect(reminders()).toBe("2");
        const second = one(
          `SELECT id FROM public.notifications WHERE opportunity_id = '${opp}' AND kind = 'refund_reminder' AND params->>'round' = '2'`,
        );
        expect(
          await answerReminder(admin, K, { notificationId: second, answer: "not_yet" }),
        ).toEqual({ status: "saved" });
        one(
          `UPDATE public.notifications SET params = params || jsonb_build_object('answered_at', now() - interval '10 days') WHERE id = '${second}'`,
        );
        expect(await remind()).toBe(0); // deux rappels au plus
        expect(reminders()).toBe("2");
        expect(
          one(
            `SELECT count(*) FROM public.audit_log WHERE action = 'reminder.answered' AND actor_id = '${K}'`,
          ),
        ).toBe("2");

        // « Le magasin a refusé » : la déclaration de refus du client ; aucun montant, aucune preuve.
        one(
          `UPDATE public.notifications SET params = params - 'answer', read_at = NULL WHERE id = '${second}'`,
        );
        expect(
          await answerReminder(admin, K, { notificationId: second, answer: "refused" }),
        ).toEqual({
          status: "saved",
          declared: "saved",
        });
        expect(one(`SELECT status FROM public.opportunities WHERE id = '${opp}'`)).toBe("rejected");
        expect(one(`SELECT count(*) FROM public.refund_declarations WHERE user_id = '${K}'`)).toBe(
          "0",
        );
        expect(
          one(
            `SELECT count(*) FROM public.notifications WHERE opportunity_id = '${opp}' AND kind = 'refund_reminder' AND read_at IS NULL`,
          ),
        ).toBe("0");

        // Ancienne « demande faite » : rien n'est converti, elle reste lisible et reçoit le rappel comme une baisse possible.
        const item2 = one(
          `SELECT id FROM public.receipt_items WHERE receipt_id = '${r}' AND sku = '99000002'`,
        );
        expect(
          await simulatePriceReading(
            admin,
            K,
            { itemId: item2, priceCents: 15000, dayOffset: 8 },
            env,
            now,
          ),
        ).toMatchObject({ status: "done", opportunity: true });
        const opp2 = one(
          `SELECT o.id FROM public.opportunities o JOIN public.watches w ON w.id = o.watch_id WHERE w.receipt_item_id = '${item2}'`,
        );
        one(`UPDATE public.opportunities SET status = 'claim_in_progress' WHERE id = '${opp2}'`);
        age(`opportunity_id = '${opp2}' AND kind = 'opportunity'`, "2 days");
        expect(await remind()).toBe(1);
        expect(one(`SELECT status FROM public.opportunities WHERE id = '${opp2}'`)).toBe(
          "claim_in_progress",
        );
      },
      30_000,
    );
    afterAll(() => {
      if (enabled) one(`DELETE FROM auth.users WHERE id = '${K}'`);
    });
  });

  describe("phase 4d: optional proof; a proof is always erased (ticket, account, deletion queue)", () => {
    const L = "a4000000-0000-4000-8000-0000000000a4";
    beforeAll(() => {
      if (!enabled) return;
      seedUser(L, "l@example.test");
      // Compte supprimé par l'API d'authentification : ses colonnes de jeton ne doivent pas être NULL.
      one(`UPDATE auth.users SET confirmation_token = '', recovery_token = '', email_change_token_new = '',
           email_change = '', email_change_token_current = '', phone_change = '', phone_change_token = '',
           reauthentication_token = '' WHERE id = '${L}'`);
      one(`INSERT INTO public.price_provider_budget (provider, enabled) VALUES ('simulated_local', true)
           ON CONFLICT (provider) DO UPDATE SET enabled = true, stopped_reason = NULL`);
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "no proof is accepted; export shows it; deleting the account erases the proof file",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date("2027-01-10T15:00:00Z");
        const hash = "4".repeat(64);
        const r = one(
          `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${L}', '${hash}', '${L}/${hash}.png', 'image/png', 10) RETURNING id`,
        );
        expect(await analyzeReceiptV1(admin, r, env, now)).toBe("saved");
        const items = one(
          `SELECT string_agg(id::text, ',' ORDER BY line_number) FROM public.receipt_items WHERE receipt_id = '${r}' AND sku IS NOT NULL`,
        ).split(",");
        const opps: string[] = [];
        for (const [i, price] of [
          [items[0]!, 44999],
          [items[1]!, 15000],
        ] as const) {
          expect(
            await simulatePriceReading(
              admin,
              L,
              { itemId: i, priceCents: price, dayOffset: 12 },
              env,
              now,
            ),
          ).toMatchObject({ status: "done", opportunity: true });
          opps.push(
            one(
              `SELECT o.id FROM public.opportunities o JOIN public.watches w ON w.id = o.watch_id WHERE w.receipt_item_id = '${i}'`,
            ),
          );
        }
        // Sans preuve : enregistrée, comptée dans le Wallet comme « déclaré par vous ».
        expect(
          await declareRefund(admin, L, {
            opportunityId: opps[0]!,
            status: "refund_received",
            amountCents: 5000,
          }),
        ).toBe("saved");
        expect((await walletTotals(admin, L)).receivedCents).toBe(5000);
        expect(
          one(
            `SELECT (details->>'with_proof') FROM public.audit_log WHERE action = 'refund.declared' AND actor_id = '${L}'`,
          ),
        ).toBe("false");
        // Avec preuve : revérifiée puis attachée.
        const bytes = new TextEncoder().encode("recu-remboursement-fictif-l").buffer;
        const proof = { hash: await sha256Hex(bytes), mime: "image/png", size: bytes.byteLength };
        const path = `${L}/${opps[1]}/${proof.hash}.png`;
        expect(
          (
            await admin.storage
              .from("proofs")
              .upload(path, new Uint8Array(bytes), { contentType: "image/png" })
          ).error,
        ).toBeNull();
        expect(
          await declareRefund(admin, L, {
            opportunityId: opps[1]!,
            status: "refund_received",
            amountCents: 4999,
            proof,
          }),
        ).toBe("saved");
        // Export : les deux déclarations, l'une sans preuve, l'autre avec son chemin.
        const exported = (await exportUserData(admin, L)) as {
          refund_declarations: { amount_cents: number; proof_path: string | null }[];
        };
        expect(exported.refund_declarations.map((d) => [d.amount_cents, d.proof_path])).toEqual([
          [5000, null],
          [4999, path],
        ]);
        const files = async () =>
          ((await admin.storage.from("proofs").list(`${L}/${opps[1]}`)).data ?? []).length;
        expect(await files()).toBe(1);
        // Suppression du compte : tout part, et la file d'effacement efface réellement le fichier de preuve.
        expect(await deleteAccount(admin as never, L)).toMatchObject({
          status: "deleted",
          failed: 0,
        });
        expect(await files()).toBe(0);
        expect(one(`SELECT count(*) FROM public.file_deletions WHERE path LIKE '${L}/%'`)).toBe(
          "0",
        );
        expect(one(`SELECT count(*) FROM public.refund_declarations WHERE user_id = '${L}'`)).toBe(
          "0",
        );
      },
      30_000,
    );
    afterAll(() => {
      if (enabled) one(`DELETE FROM auth.users WHERE id = '${L}'`);
    });
  });

  describe("phase 5: consent guard for accounts created without consent (e.g. Google sign-in)", () => {
    it.skipIf(!apiUrl || !serviceKey)(
      "an account created without the privacy box has no consent; the server records it once; refusing deletes the account",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        // Comme une première connexion Google : le service d'authentification crée le compte, sans métadonnée de consentement.
        const created = await admin.auth.admin.createUser({
          email: "google-fictif@example.test",
          email_confirm: true,
          user_metadata: { full_name: "Compte fictif" },
        });
        expect(created.error).toBeNull();
        const G = created.data.user!.id;
        expect(
          one(
            `SELECT coalesce(privacy_accepted_at::text, 'null') FROM public.profiles WHERE id = '${G}'`,
          ),
        ).toBe("null");
        expect(await hasPrivacyConsent(admin as never, G)).toBe(false);
        // Le navigateur ne peut pas écrire son consentement lui-même (lecture seule sous RLS).
        const own = asUser(
          G,
          `UPDATE public.profiles SET privacy_accepted_at = now() WHERE id = '${G}' RETURNING id`,
        );
        expect(own.out).not.toContain(G);
        expect(
          one(
            `SELECT coalesce(privacy_accepted_at::text, 'null') FROM public.profiles WHERE id = '${G}'`,
          ),
        ).toBe("null");
        // Le serveur l'enregistre, une seule fois, avec une ligne d'audit.
        expect(await acceptPrivacy(admin as never, G)).toEqual({ status: "accepted" });
        expect(await acceptPrivacy(admin as never, G)).toEqual({ status: "already" });
        expect(await hasPrivacyConsent(admin as never, G)).toBe(true);
        expect(
          asUser(
            G,
            `SELECT (privacy_accepted_at IS NOT NULL)::text FROM public.profiles WHERE id = '${G}'`,
          ).out,
        ).toContain("true");
        expect(
          one(
            `SELECT count(*) FROM public.audit_log WHERE actor_id = '${G}' AND action = 'privacy.accepted'`,
          ),
        ).toBe("1");
        // Refus (ou suppression) : le compte et ses lignes partent.
        expect(await deleteAccount(admin as never, G)).toMatchObject({
          status: "deleted",
          failed: 0,
        });
        expect(one(`SELECT count(*) FROM auth.users WHERE id = '${G}'`)).toBe("0");
        expect(one(`SELECT count(*) FROM public.profiles WHERE id = '${G}'`)).toBe("0");
      },
      30_000,
    );
  });

  describe("phase 7: simulated Price Protect (0009): final choice, capped budget, codes, Loi 25", () => {
    const P = "a7000000-0000-4000-8000-0000000000a7";
    const Q = "a7000000-0000-4000-8000-0000000000b7";
    const tokens = (id: string) =>
      one(`UPDATE auth.users SET confirmation_token = '', recovery_token = '', email_change_token_new = '',
           email_change = '', email_change_token_current = '', phone_change = '', phone_change_token = '',
           reauthentication_token = '' WHERE id = '${id}'`);
    beforeAll(() => {
      if (!enabled) return;
      seedUser(P, "p@example.test");
      seedUser(Q, "q@example.test");
      tokens(P);
      tokens(Q);
      one(`INSERT INTO public.merchants (name, aliases) VALUES ('Best Buy', '{BEST BUY,BESTBUY}')
           ON CONFLICT (name) DO UPDATE SET aliases = EXCLUDED.aliases`);
      one(
        `INSERT INTO public.brands (name, logo_path, accent_color, is_demo) VALUES ('Marque Test', '/brands/marque-test.svg', '#0F766E', true)`,
      );
      one(`INSERT INTO public.protection_offers (brand_id, merchant_id, window_days, drop_cents, gift_card_cents, coupon_cents, coupon_valid_days, budget_cents)
           SELECT b.id, m.id, 14, 1000, 800, 1000, 30, 2000 FROM public.brands b, public.merchants m
           WHERE b.name = 'Marque Test' AND m.name = 'Best Buy'`);
      one(`INSERT INTO public.protection_offer_products (offer_id, sku, label)
           SELECT id, s, l FROM public.protection_offers, (VALUES ('99000002', 'CASQUE SANS FIL DEMO'), ('99000003', 'CABLE HDMI 2M DEMO')) v(s, l)`);
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "simulate → notify → choose once → mark used → expire → export → delete",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date("2027-01-10T15:00:00Z");
        const receiptFor = async (user: string, h: string) => {
          const hash = h.repeat(64);
          const r = one(
            `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${user}', '${hash}', '${user}/${hash}.png', 'image/png', 10) RETURNING id`,
          );
          expect(await analyzeReceiptV1(admin, r, env, now)).toBe("saved");
          return {
            r,
            items: one(
              `SELECT string_agg(id::text, ',' ORDER BY line_number) FROM public.receipt_items WHERE receipt_id = '${r}' AND sku IS NOT NULL`,
            ).split(","),
          };
        };
        const p = await receiptFor(P, "7");
        const q = await receiptFor(Q, "8");
        const offer = () =>
          one(`SELECT reserved_cents || '/' || budget_cents FROM public.protection_offers`);
        const sim = (u: string, item: string, dayOffset = 0) =>
          simulatePriceProtect(admin, u, { itemId: item, dayOffset }, env, now);

        // Ligne non visée (SKU absent de l'offre), hors fenêtre (achat il y a 3 jours + 12 > 14).
        expect((await sim(P, p.items[0]!)).status).toBe("not_covered");
        expect((await sim(P, p.items[2]!, 12)).status).toBe("outside_window");
        // Baisse créée, réservée au maximum (10 $), une seule fois par ligne.
        const a = await sim(P, p.items[1]!);
        expect(a.status).toBe("created");
        expect(await sim(P, p.items[1]!)).toEqual({ status: "already", eventId: a.eventId });
        expect(offer()).toBe("1000/2000");
        expect(
          one(
            `SELECT count(*) || ':' || min(params->>'dropCents') FROM public.notifications WHERE user_id = '${P}' AND kind = 'price_protect' AND protection_event_id = '${a.eventId}'`,
          ),
        ).toBe("1:1000");
        // Une autre cliente utilise le reste du budget ; la suivante est refusée (plafond).
        const b = await sim(Q, q.items[1]!);
        expect(b.status).toBe("created");
        expect(offer()).toBe("2000/2000");
        expect((await sim(P, p.items[2]!)).status).toBe("budget_exhausted");

        // Q choisit la carte cadeau : 8 $, code fictif, expiration inconnue ; 2 $ rendus au budget. Définitif.
        const g = await chooseProtect(admin, Q, { eventId: b.eventId!, choice: "gift_card" }, env);
        expect(g.status).toBe("saved");
        expect(offer()).toBe("1800/2000");
        expect(
          one(
            `SELECT kind || ':' || value_cents || ':' || coalesce(expires_on::text, 'null') || ':' || (code ~ '^FICTIF-G-[0-9]{8}$') FROM public.protection_rewards WHERE id = '${g.rewardId}'`,
          ),
        ).toBe("gift_card:800:null:true");
        expect(
          await chooseProtect(admin, Q, { eventId: b.eventId!, choice: "gift_card" }, env),
        ).toEqual({ status: "unchanged", rewardId: g.rewardId });
        expect(
          await chooseProtect(admin, Q, { eventId: b.eventId!, choice: "coupon" }, env),
        ).toEqual({ status: "already_chosen", rewardId: g.rewardId });
        expect(offer()).toBe("1800/2000");
        // P ne peut pas choisir pour Q.
        expect(
          (await chooseProtect(admin, P, { eventId: b.eventId!, choice: "coupon" }, env)).status,
        ).toBe("unknown_event");

        // P choisit le coupon : 10 $ (8 $ + 2 $), expire 30 jours plus tard ; notification lue.
        const c = await chooseProtect(admin, P, { eventId: a.eventId!, choice: "coupon" }, env);
        expect(c.status).toBe("saved");
        expect(
          one(
            `SELECT value_cents || ':' || (expires_on - (now() AT TIME ZONE 'America/Toronto')::date) || ':' || (code ~ '^FICTIF-C-[0-9]{8}$') FROM public.protection_rewards WHERE id = '${c.rewardId}'`,
          ),
        ).toBe("1000:30:true");
        expect(
          one(
            `SELECT (read_at IS NOT NULL)::text FROM public.notifications WHERE protection_event_id = '${a.eventId}'`,
          ),
        ).toBe("true");
        // Lecture sous RLS : chacun voit les siens, et ne peut rien écrire.
        expect(asUser(P, `SELECT count(*) FROM public.protection_rewards`).out).toContain("1");
        expect(
          asUser(P, `SELECT count(*) FROM public.protection_rewards WHERE user_id = '${Q}'`).out,
        ).toContain("0");
        expect(
          asUser(
            P,
            `UPDATE public.protection_rewards SET status = 'available' WHERE id = '${c.rewardId}'`,
          ).ok,
        ).toBe(false);
        expect(
          asUser(P, `SELECT public.v1_choose_protect('${P}', '${a.eventId}', 'gift_card')`).ok,
        ).toBe(false);

        // « Marquer comme utilisé » : déclaré par la cliente.
        expect(await markRewardUsed(admin, P, c.rewardId!, env)).toBe("saved");
        expect(await markRewardUsed(admin, P, c.rewardId!, env)).toBe("unchanged");
        // Expiration à l'ouverture de l'app (aucun worker) : un coupon dépassé passe à « expiré ».
        one(
          `UPDATE public.protection_rewards SET expires_on = (now() AT TIME ZONE 'America/Toronto')::date - 1 WHERE id = '${g.rewardId}'`,
        );
        const listed = await listMyProtect(admin, admin, Q);
        expect(listed.map((e) => [e.choice, e.reward?.status, e.brand.name])).toEqual([
          ["gift_card", "expired", "Marque Test"],
        ]);
        expect(await markRewardUsed(admin, Q, g.rewardId!, env)).toBe("expired");

        // Loi 25 : export complet ; le ticket supprimé laisse le coupon à la cliente ; le compte supprimé efface tout.
        const exp = (await exportUserData(admin, P)) as {
          protection_events: unknown[];
          protection_rewards: { code: string }[];
        };
        expect(exp.protection_events).toHaveLength(1);
        expect(exp.protection_rewards.map((r) => r.code)).toHaveLength(1);
        one(`DELETE FROM public.receipts WHERE id = '${p.r}'`);
        expect(
          one(
            `SELECT count(*) || ':' || count(receipt_item_id) FROM public.protection_events WHERE user_id = '${P}'`,
          ),
        ).toBe("1:0");
        expect(await deleteAccount(admin as never, P)).toMatchObject({
          status: "deleted",
          failed: 0,
        });
        for (const t of ["protection_events", "protection_rewards", "notifications"])
          expect(one(`SELECT count(*) FROM public.${t} WHERE user_id = '${P}'`), t).toBe("0");
        expect(one(`SELECT count(*) FROM public.file_deletions WHERE path LIKE '${P}/%'`)).toBe(
          "0",
        );
        expect(await deleteAccount(admin as never, Q)).toMatchObject({
          status: "deleted",
          failed: 0,
        });
        expect(one(`SELECT count(*) FROM public.protection_rewards`)).toBe("0");
      },
      30_000,
    );
    afterAll(() => {
      if (!enabled) return;
      one(`DELETE FROM auth.users WHERE id IN ('${P}', '${Q}')`);
      one(`DELETE FROM public.protection_offers`);
      one(`DELETE FROM public.brands`);
    });
  });

  describe("phase 6a: checks after reading (0010): one field corrected, critical fields block watches, tokens, Loi 25", () => {
    const K = "a6000000-0000-4000-8000-0000000000a6";
    beforeAll(() => {
      if (!enabled) return;
      seedUser(K, "k@example.test");
      one(`UPDATE auth.users SET confirmation_token = '', recovery_token = '', email_change_token_new = '',
           email_change = '', email_change_token_current = '', phone_change = '', phone_change_token = '',
           reauthentication_token = '' WHERE id = '${K}'`);
      one(`INSERT INTO public.merchants (name, aliases) VALUES ('Best Buy', '{BEST BUY,BESTBUY}')
           ON CONFLICT (name) DO UPDATE SET aliases = EXCLUDED.aliases`);
      one(
        `INSERT INTO public.merchants (name) VALUES ('Toys R Us'), ('Babies R Us') ON CONFLICT (name) DO NOTHING`,
      );
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "replay → to check → fix only the flagged field → watches; export; delete",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date();
        const receipt = async (h: string, fixture: string) => {
          const hash = h.repeat(64);
          const r = one(
            `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${K}', '${hash}', '${K}/${hash}.png', 'image/png', 10) RETURNING id`,
          );
          expect(await analyzeReceiptV1(admin, r, env, now, { fixture })).toBe("saved");
          return r;
        };
        const state = (r: string) =>
          one(
            `SELECT status || ':' || coalesce(failure_code, '-') || ':' || coalesce(purchase_date::text, 'null') FROM public.receipts WHERE id = '${r}'`,
          );
        const watches = (r: string) =>
          one(
            `SELECT count(*) FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.receipt_id = '${r}'`,
          );
        const checkId = (r: string, field: string) =>
          one(
            `SELECT id FROM public.receipt_checks WHERE receipt_id = '${r}' AND field = '${field}' AND resolved_at IS NULL`,
          );

        // Date dans le futur : ticket enregistré « à vérifier », date non retenue, aucune surveillance ; jetons comptés.
        const d = await receipt("a", "date-future");
        expect(state(d)).toBe("needs_review:checks_pending:null");
        expect(watches(d)).toBe("0");
        expect(
          one(
            `SELECT code || ':' || read_value FROM public.receipt_checks WHERE receipt_id = '${d}'`,
          ),
        ).toMatch(/^date_future:\d{4}-/);
        expect(
          one(
            `SELECT input_tokens || '/' || output_tokens FROM public.receipt_analyses WHERE receipt_id = '${d}'`,
          ),
        ).toBe("1650/420");
        expect(
          one(
            `SELECT input_tokens || '/' || output_tokens FROM public.ocr_usage WHERE user_id = '${K}'`,
          ),
        ).toBe("1650/420");
        // Le navigateur ne peut ni lire les contrôles d'un autre, ni écrire, ni appeler la fonction.
        expect(asUser(K, `SELECT count(*) FROM public.receipt_checks`).out).toContain("1");
        expect(asUser(A, `SELECT count(*) FROM public.receipt_checks`).out).toContain("0");
        expect(asUser(K, `UPDATE public.receipt_checks SET resolved_at = now()`).ok).toBe(false);
        expect(
          asUser(
            K,
            `SELECT public.v1_correct_receipt_check('${K}', '${checkId(d, "purchase_date")}', '{}')`,
          ).ok,
        ).toBe(false);
        // Une autre personne ne peut pas corriger ; une date implausible est refusée ; la bonne date crée les surveillances.
        expect(
          await correctReceiptCheck(admin, A, checkId(d, "purchase_date"), "2026-12-01", now),
        ).toBe("unknown_check");
        const future = new Date(now.getTime() + 5 * 86_400_000).toISOString().slice(0, 10);
        expect(await correctReceiptCheck(admin, K, checkId(d, "purchase_date"), future, now)).toBe(
          "date_future",
        );
        const good = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
        const cid = checkId(d, "purchase_date");
        expect(await correctReceiptCheck(admin, K, cid, good, now)).toBe("saved");
        expect(state(d)).toBe(`completed:-:${good}`);
        expect(watches(d)).toBe("1");
        expect(await correctReceiptCheck(admin, K, cid, good, now)).toBe("already_resolved");

        // SKU mal lu : SKU non enregistré tant qu'il n'est pas vérifié ; corrigé, la ligne est surveillée et l'original gardé.
        const s = await receipt("b", "sku-ocr-confusion");
        expect(
          one(`SELECT coalesce(sku, 'null') FROM public.receipt_items WHERE receipt_id = '${s}'`),
        ).toBe("null");
        expect(watches(s)).toBe("0");
        expect(await correctReceiptCheck(admin, K, checkId(s, "sku"), "9900002", now)).toBe(
          "sku_format",
        );
        expect(await correctReceiptCheck(admin, K, checkId(s, "sku"), "99000002", now)).toBe(
          "saved",
        );
        expect(
          one(
            `SELECT sku || ':' || (original_values->>'sku') FROM public.receipt_items WHERE receipt_id = '${s}'`,
          ),
        ).toBe("99000002:99OOOOO2");
        expect(watches(s)).toBe("1");
        expect(state(s).startsWith("completed:-:")).toBe(true);

        // Enseigne ambiguë : « à confirmer », rien de surveillé ; la cliente choisit, les surveillances suivent.
        const m = await receipt("c", "merchant-ambiguous");
        expect(state(m).startsWith("needs_review:merchant_ambiguous:")).toBe(true);
        const toys = one(`SELECT id FROM public.merchants WHERE name = 'Toys R Us'`);
        expect(await correctReceiptCheck(admin, K, checkId(m, "merchant"), toys, now)).toBe(
          "saved",
        );
        expect(
          one(
            `SELECT m.name FROM public.receipts r JOIN public.merchants m ON m.id = r.merchant_id WHERE r.id = '${m}'`,
          ),
        ).toBe("Toys R Us");
        expect(watches(m)).toBe("1");

        // Total incohérent : signalé, mais les lignes sont surveillées ; la cliente confirme le total imprimé.
        const t = await receipt("d", "total-mismatch");
        expect(watches(t)).toBe("3");
        expect(await correctReceiptCheck(admin, K, checkId(t, "total"), "863,41", now)).toBe(
          "saved",
        );
        expect(
          one(`SELECT total_cents || ':' || status FROM public.receipts WHERE id = '${t}'`),
        ).toBe("86341:completed");

        // Réponse invalide : refus propre, ticket « lecture impossible », rien deviné.
        const x = await receipt("e", "invalid-json");
        expect(state(x)).toBe("failed:ocr_invalid_response:null");
        expect(one(`SELECT count(*) FROM public.receipt_items WHERE receipt_id = '${x}'`)).toBe(
          "0",
        );

        // La base refuse un ticket « terminé » avec des contrôles en attente (le serveur ne peut pas se tromper en silence).
        const y = one(
          `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${K}', '${"f".repeat(64)}', '${K}/f.png', 'image/png', 10) RETURNING id`,
        );
        const bad = await admin.rpc("v1_save_receipt_analysis", {
          p_receipt: y,
          p_payload: {
            provider: "simulated",
            status: "completed",
            items: [],
            checks: [{ field: "total", code: "total_mismatch" }],
          },
        });
        expect(bad.error).not.toBeNull();

        // Loi 25 : contrôles dans l'export ; tout part avec le compte.
        const exp = (await exportUserData(admin, K)) as { receipt_checks: unknown[] };
        expect(exp.receipt_checks).toHaveLength(4);
        expect(await deleteAccount(admin as never, K)).toMatchObject({ status: "deleted" });
        expect(one(`SELECT count(*) FROM public.receipt_checks`)).toBe("0");
      },
      30_000,
    );
    afterAll(() => {
      if (!enabled) return;
      one(`DELETE FROM auth.users WHERE id = '${K}'`);
    });
  });

  describe("phase 8 A: admin correction queue (0011): role in DB, server-side check, audit, neutral notification", () => {
    const U = "a8000000-0000-4000-8000-0000000000a8";
    const ADM = "a8000000-0000-4000-8000-0000000000ad";
    beforeAll(() => {
      if (!enabled) return;
      for (const [id, email] of [
        [U, "u8@example.test"],
        [ADM, "admin8@example.test"],
      ] as const) {
        seedUser(id, email);
        one(`UPDATE auth.users SET confirmation_token = '', recovery_token = '', email_change_token_new = '',
             email_change = '', email_change_token_current = '', phone_change = '', phone_change_token = '',
             reauthentication_token = '' WHERE id = '${id}'`);
      }
      one(`INSERT INTO public.merchants (name, aliases) VALUES ('Best Buy', '{BEST BUY,BESTBUY}')
           ON CONFLICT (name) DO UPDATE SET aliases = EXCLUDED.aliases`);
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "nobody is admin by default; the queue notifies admins; only an admin corrects; audit old/new; user notified",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date();
        // Jamais admin par défaut ; le navigateur ne peut pas se l'attribuer.
        expect(one(`SELECT count(*) FROM public.profiles WHERE is_admin`)).toBe("0");
        expect(asUser(U, `UPDATE public.profiles SET is_admin = true WHERE id = '${U}'`).ok).toBe(
          false,
        );
        expect(asUser(U, `SELECT public.v1_admin_log_open('${U}', gen_random_uuid())`).ok).toBe(
          false,
        );
        one(`UPDATE public.profiles SET is_admin = true WHERE id = '${ADM}'`);

        const hash = "8".repeat(64);
        const r = one(
          `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${U}', '${hash}', '${U}/${hash}.png', 'image/png', 10) RETURNING id`,
        );
        expect(await analyzeReceiptV1(admin, r, env, now, { fixture: "sku-ocr-confusion" })).toBe(
          "saved",
        );
        // Entrée dans la file : une notification in-app pour l'admin (aucune pour l'utilisateur).
        expect(
          one(
            `SELECT count(*) FROM public.notifications WHERE kind = 'admin_review' AND user_id = '${ADM}' AND receipt_id = '${r}'`,
          ),
        ).toBe("1");
        expect(one(`SELECT count(*) FROM public.notifications WHERE user_id = '${U}'`)).toBe("0");
        const cid = one(
          `SELECT id FROM public.receipt_checks WHERE receipt_id = '${r}' AND resolved_at IS NULL`,
        );

        // L'utilisateur lui-même ne passe pas par la correction admin ; le serveur et la base revérifient le rôle.
        expect(await adminCorrectCheck(admin, U, cid, "99000002", now)).toBe("forbidden");
        expect(
          one(
            `SELECT public.v1_admin_correct_check('${U}', '${cid}', '{"value":"99000002","plan":{"status":"completed","watches":[]}}')`,
          ),
        ).toBe("forbidden");
        // Mêmes contrôles qu'avant : un SKU au mauvais format est refusé.
        expect(await adminCorrectCheck(admin, ADM, cid, "9900002", now)).toBe("sku_format");
        expect(one(`SELECT public.v1_admin_log_open('${ADM}', '${r}')`)).toBe("logged");
        expect(await adminCorrectCheck(admin, ADM, cid, "99000002", now)).toBe("saved");
        expect(await adminCorrectCheck(admin, ADM, cid, "99000002", now)).toBe("already_resolved");

        // Surveillance créée ; journal : ouverture et correction (ancienne/nouvelle valeur) attribuées à l'admin.
        expect(
          one(
            `SELECT count(*) FROM public.watches w JOIN public.receipt_items i ON i.id = w.receipt_item_id WHERE i.receipt_id = '${r}'`,
          ),
        ).toBe("1");
        expect(
          one(
            `SELECT count(*) FROM public.audit_log WHERE actor_id = '${ADM}' AND action = 'admin.receipt_opened' AND entity_id = '${r}'`,
          ),
        ).toBe("1");
        expect(
          one(
            `SELECT (details->>'field') || ':' || (details->>'read_value') || ':' || coalesce(details->>'old_value', 'null') || ':' || (details->>'new_value') FROM public.audit_log WHERE actor_id = '${ADM}' AND action = 'admin.check_corrected'`,
          ),
        ).toBe("sku:99OOOOO2:null:99000002");
        expect(
          one(
            `SELECT actor_id FROM public.audit_log WHERE action = 'receipt.check_resolved' AND entity_id = '${r}'`,
          ),
        ).toBe(ADM);
        // Notification neutre à l'utilisateur (au moins un article surveillé) ; celle de l'admin est lue.
        expect(
          one(
            `SELECT kind || ':' || (params->>'watched') FROM public.notifications WHERE user_id = '${U}'`,
          ),
        ).toBe("receipt_ready:1");
        expect(
          one(
            `SELECT count(*) FROM public.notifications WHERE kind = 'admin_review' AND read_at IS NULL`,
          ),
        ).toBe("0");
        // Bogue signalé (phase 8 A) : le propriétaire doit LIRE « Ticket prêt » comme le fait /notifications,
        // sous RLS, avec le filtre d'échéance ; l'admin ne la voit jamais.
        expect(
          asUser(
            U,
            `SELECT count(*) FROM public.notifications WHERE kind = 'receipt_ready' AND receipt_id = '${r}' AND due_at <= now()`,
          ).out,
        ).toBe("1");
        expect(
          asUser(ADM, `SELECT count(*) FROM public.notifications WHERE kind = 'receipt_ready'`).out,
        ).toBe("0");
        expect(
          one(
            `SELECT count(*) FROM public.notifications WHERE kind = 'receipt_ready' AND user_id = '${ADM}'`,
          ),
        ).toBe("0");
        const readAs = async (uid: string) => {
          const { data, error } = await admin
            .from("notifications")
            .select(V1_NOTIFICATION_SELECT)
            .eq("user_id", uid)
            .lte("due_at", new Date().toISOString())
            .order("created_at", { ascending: false });
          expect(error).toBeNull();
          return (data ?? []).map((x) => toV1Notification(x as never));
        };
        const ownerItems = await readAs(U);
        expect(ownerItems).toHaveLength(1);
        expect(ownerItems[0]).toMatchObject({
          kind: "receipt_ready",
          receiptId: r,
          watched: 1,
          potentialCents: null,
          read: false,
        });
        expect((await readAs(ADM)).map((n) => n?.kind)).toEqual(["admin_review"]);

        // L'utilisateur supprime son ticket : la notification admin part avec.
        one(`DELETE FROM public.receipts WHERE id = '${r}'`);
        expect(one(`SELECT count(*) FROM public.notifications WHERE kind = 'admin_review'`)).toBe(
          "0",
        );
      },
      30_000,
    );
    afterAll(() => {
      if (!enabled) return;
      one(`DELETE FROM auth.users WHERE id IN ('${U}', '${ADM}')`);
    });
  });

  describe("phase 8 C: simulated daily task: prices, drops, notifications, reminders, expiry; idempotent; logged", () => {
    const S = "a8000000-0000-4000-8000-0000000000c8";
    beforeAll(() => {
      if (!enabled) return;
      seedUser(S, "s8@example.test");
      one(`UPDATE auth.users SET confirmation_token = '', recovery_token = '', email_change_token_new = '',
           email_change = '', email_change_token_current = '', phone_change = '', phone_change_token = '',
           reauthentication_token = '' WHERE id = '${S}'`);
      one(`INSERT INTO public.price_provider_budget (provider, enabled) VALUES ('simulated_local', true)
           ON CONFLICT (provider) DO UPDATE SET enabled = true, spent_cents = 0, stopped_reason = NULL`);
    });
    it.skipIf(!apiUrl || !serviceKey)(
      "one run creates drops + notifications; a rerun creates nothing; reminders once; expiry stops everything",
      async () => {
        const admin = createClient(apiUrl, serviceKey, { auth: { persistSession: false } });
        const env = { DEALSCAN_V1_SIMULATION: "true", SUPABASE_URL: apiUrl };
        const now = new Date("2027-03-10T15:00:00Z");
        expect(
          await runDailyTask(
            admin,
            { ...env, SUPABASE_URL: "https://x.supabase.co" },
            "manual",
            now,
          ),
        ).toEqual({
          status: "simulation_disabled",
        });
        const hash = "c".repeat(64);
        const r = one(
          `INSERT INTO public.receipts (user_id, file_hash, storage_path, mime_type, file_size) VALUES ('${S}', '${hash}', '${S}/${hash}.png', 'image/png', 10) RETURNING id`,
        );
        expect(await analyzeReceiptV1(admin, r, env, now)).toBe("saved");
        one(`UPDATE public.watches SET deadline = DATE '2027-03-30' WHERE user_id = '${S}'`);
        const count = (sql: string) => one(`SELECT count(*) FROM ${sql}`);
        const opps = () =>
          count(`public.opportunities WHERE user_id = '${S}' AND status = 'to_confirm'`);
        const notes = (kind: string) =>
          count(`public.notifications WHERE user_id = '${S}' AND kind = '${kind}'`);

        // 1re exécution : prix fictifs 449,99 $ (au lieu de 499,99) et 179,99 $ (au lieu de 199,99) → 2 baisses possibles.
        const first = await runDailyTask(admin, env, "manual", now);
        expect(first.status).toBe("succeeded");
        expect(opps()).toBe("2");
        expect(notes("opportunity")).toBe("2");
        expect(
          one(
            `SELECT string_agg(potential_cents::text, ',' ORDER BY potential_cents) FROM public.opportunities WHERE user_id = '${S}'`,
          ),
        ).toBe("2000,5000");
        const run1 = first as { runId: string; counters: { pricesRead: number } };
        expect(run1.counters.pricesRead).toBeGreaterThanOrEqual(2);
        expect(
          one(
            `SELECT status || ':' || trigger || ':' || day || ':' || (finished_at IS NOT NULL) || ':' || jsonb_array_length(errors) FROM public.scheduler_runs WHERE id = '${run1.runId}'`,
          ),
        ).toBe("succeeded:manual:2027-03-10:true:0");

        // Relance le même jour : aucun doublon (un relevé par produit et par jour ; clés de déduplication).
        const second = (await runDailyTask(admin, env, "manual", now)) as {
          status: string;
          counters: { pricesRead: number; alreadyToday: number };
        };
        expect(second.status).toBe("succeeded");
        expect(second.counters.pricesRead).toBe(0);
        expect(second.counters.alreadyToday).toBeGreaterThanOrEqual(2);
        expect(opps()).toBe("2");
        expect(notes("opportunity")).toBe("2");

        // Rappel J+1 : une seule fois par baisse possible, même si la tâche est relancée.
        one(
          `UPDATE public.notifications SET created_at = now() - interval '2 days' WHERE user_id = '${S}' AND kind = 'opportunity'`,
        );
        await runDailyTask(admin, env, "manual", now);
        await runDailyTask(admin, env, "manual", now);
        expect(notes("refund_reminder")).toBe("2");

        // Une exécution en cours bloque un second lancement (pas de course).
        const lock = one(
          `INSERT INTO public.scheduler_runs (task, trigger, day) VALUES ('daily', 'scheduler', DATE '2027-03-10') RETURNING id`,
        );
        expect(await runDailyTask(admin, env, "manual", now)).toEqual({
          status: "already_running",
        });
        one(`DELETE FROM public.scheduler_runs WHERE id = '${lock}'`);

        // Fin de la fenêtre (30/60 jours) : surveillances et baisses jamais déclarées expirent ; plus de rappel ni de relevé.
        one(
          `UPDATE public.notifications SET params = params || '{"answer":"not_yet","answered_at":"2027-01-01T00:00:00Z"}' WHERE user_id = '${S}' AND kind = 'refund_reminder'`,
        );
        const later = new Date("2027-04-02T15:00:00Z");
        const expired = (await runDailyTask(admin, env, "manual", later)) as {
          counters: { watchesExpired: number; opportunitiesExpired: number };
        };
        expect(expired.counters.watchesExpired).toBeGreaterThanOrEqual(3);
        expect(expired.counters.opportunitiesExpired).toBeGreaterThanOrEqual(2);
        expect(count(`public.watches WHERE user_id = '${S}' AND status = 'expired'`)).toBe("3");
        expect(count(`public.opportunities WHERE user_id = '${S}' AND status = 'expired'`)).toBe(
          "2",
        );
        expect(notes("refund_reminder")).toBe("2"); // le rappel J+3 ne part pas après l'expiration
        expect(count(`public.online_price_readings WHERE observed_on = DATE '2027-04-02'`)).toBe(
          "0",
        );
        // Journal : pas lisible par un utilisateur ; rien de personnel (des compteurs et des codes).
        expect(asUser(S, `SELECT count(*) FROM public.scheduler_runs`).ok).toBe(false);
        expect(
          one(
            `SELECT count(*) FROM information_schema.columns WHERE table_name = 'scheduler_runs' AND column_name LIKE '%user%'`,
          ),
        ).toBe("0");
      },
      60_000,
    );
    afterAll(() => {
      if (!enabled) return;
      one(`DELETE FROM auth.users WHERE id = '${S}'`);
    });
  });
});

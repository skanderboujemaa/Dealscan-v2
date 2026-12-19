// Schéma V1 sur une base Supabase locale JETABLE et vide (opt-in). Données entièrement fictives.
// Lancement : DEALSCAN_V1_DB_TEST=1 DEALSCAN_V1_DB_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres bunx vitest run src/test/v1-schema.integration.test.ts
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env["DEALSCAN_V1_DB_TEST"] === "1";
const url = process.env["DEALSCAN_V1_DB_URL"] ?? "";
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
    one(`INSERT INTO public.merchants (name, aliases) VALUES ('Test Store', '{TEST STORE INC}')`);
    seedUser(A, "a@example.test");
    seedUser(B, "b@example.test");
  });
  afterAll(() => {
    if (!enabled) return;
    one(`DELETE FROM auth.users WHERE id IN ('${A}', '${B}', '${C}')`);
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

  it("OCR reservation: closed by default, then global and per-user caps", () => {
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
});

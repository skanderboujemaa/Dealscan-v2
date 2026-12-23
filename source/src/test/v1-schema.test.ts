// Contrôles statiques du schéma V1 compact (aucune base requise).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync("db/v1/migrations/0001_v1_core.sql", "utf8");
const rollback = readFileSync("db/v1/rollback/0001_v1_core.sql", "utf8");
const tables = [...sql.matchAll(/CREATE TABLE public\.(\w+) \(([\s\S]*?)\n\);/g)].map((m) => ({
  name: m[1]!,
  body: m[2]!,
}));
const rlsList =
  /FOREACH t IN ARRAY ARRAY\[([^\]]+)\] LOOP\s+EXECUTE format\('ALTER TABLE/.exec(sql)?.[1] ?? "";
const rlsTables = [...rlsList.matchAll(/'(\w+)'/g)].map((m) => m[1]!);

describe("V1 schema — static checks", () => {
  it("stays compact: 14 tables at most", () => {
    expect(tables.length).toBeGreaterThan(0);
    expect(tables.length).toBeLessThanOrEqual(14);
  });
  it("refuses an existing database (old engine or V1 already there)", () => {
    expect(sql).toContain("to_regclass('public.receipts') IS NOT NULL");
    expect(sql).toContain("to_regclass('public.price_watches') IS NOT NULL");
    expect(sql).toMatch(/RAISE EXCEPTION 'DealScan V1 : base non neuve/);
  });
  it("enables RLS on every table", () => {
    expect(new Set(rlsTables)).toEqual(new Set(tables.map((t) => t.name)));
  });
  it("every user column disappears with the account (ON DELETE CASCADE), the audit author becomes NULL", () => {
    for (const t of tables) {
      for (const line of t.body
        .split("\n")
        .filter((l) => /^\s*(user_id|id) uuid .*auth\.users/.test(l))) {
        expect(line, `${t.name}: ${line.trim()}`).toMatch(/ON DELETE CASCADE/);
      }
    }
    expect(sql).toMatch(/actor_id uuid REFERENCES auth\.users\(id\) ON DELETE SET NULL/);
    const withUser = tables.filter((t) => /\buser_id uuid/.test(t.body));
    for (const t of withUser)
      expect(t.body, t.name).toMatch(
        /user_id uuid NOT NULL REFERENCES auth\.users\(id\) ON DELETE CASCADE/,
      );
  });
  it("the browser never writes: no INSERT/UPDATE/DELETE grant to anon or authenticated", () => {
    expect(sql).not.toMatch(
      /GRANT[^;]*(INSERT|UPDATE|DELETE|ALL)[^;]*TO[^;]*(anon|authenticated)/i,
    );
    expect(sql).not.toMatch(/CREATE POLICY[^;]*FOR (INSERT|UPDATE|DELETE|ALL)[^;]*ON public\./i);
  });
  it("paid OCR is closed by default and capped per user", () => {
    expect(sql).toMatch(/ocr_global_daily_limit integer NOT NULL DEFAULT 0/);
    expect(sql).toMatch(/ocr_user_daily_limit integer NOT NULL DEFAULT 3/);
  });
  it("a price seen by the client is always declared, never verified", () => {
    expect(sql).toMatch(
      /source text NOT NULL DEFAULT 'user_declared' CHECK \(source = 'user_declared'\)/,
    );
  });
  it("server functions are callable only by the server", () => {
    for (const fn of ["v1_reserve_ocr(uuid)", "v1_wallet(uuid)"]) {
      expect(sql).toContain(
        `REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`,
      );
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`);
    }
  });
  it("rollback drops every table, function and trigger it created", () => {
    for (const t of tables) expect(rollback).toContain(`DROP TABLE IF EXISTS public.${t.name};`);
    for (const fn of ["v1_wallet(uuid)", "v1_reserve_ocr(uuid)", "v1_handle_new_user()"])
      expect(rollback).toContain(`DROP FUNCTION IF EXISTS public.${fn};`);
    expect(rollback).toContain("DROP TRIGGER IF EXISTS v1_on_auth_user_created ON auth.users;");
  });
});

describe("V1 0002 privacy — static checks", () => {
  const p = readFileSync("db/v1/migrations/0002_v1_privacy.sql", "utf8");
  const rb = readFileSync("db/v1/rollback/0002_v1_privacy.sql", "utf8");
  it("requires 0001 and refuses a second run", () => {
    expect(p).toMatch(/appliquer d''abord 0001_v1_core\.sql/);
    expect(p).toMatch(/0002 déjà appliquée/);
  });
  it("file deletion queue: RLS on, server only, no link to auth.users", () => {
    expect(p).toContain("ALTER TABLE public.file_deletions ENABLE ROW LEVEL SECURITY;");
    expect(p).toContain("REVOKE ALL ON public.file_deletions FROM PUBLIC, anon, authenticated;");
    const body = /CREATE TABLE public\.file_deletions \(([\s\S]*?)\n\);/.exec(p)?.[1] ?? "";
    expect(body).not.toMatch(/auth\.users/);
  });
  it("every server function is callable only by the server", () => {
    for (const fn of [
      "v1_receipt_delete_after(uuid)",
      "v1_purge_expired_receipts(date, integer)",
      "v1_export_user(uuid)",
    ]) {
      expect(p).toContain(`REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`);
      expect(p).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`);
      expect(rb).toContain(`DROP FUNCTION IF EXISTS public.${fn};`);
    }
  });
  it("retention = latest deadline, else 30 days after upload", () => {
    expect(p).toMatch(/SELECT max\(w\.deadline\)/);
    expect(p).toMatch(/::date \+ 30 FROM public\.receipts/);
  });
  it("rollback restores the 0001 signup trigger and drops the queue", () => {
    expect(rb).toContain("DROP TABLE IF EXISTS public.file_deletions;");
    expect(rb).toContain(
      "INSERT INTO public.profiles (id) VALUES (NEW.id) ON CONFLICT (id) DO NOTHING;",
    );
  });
});

const sql3 = readFileSync("db/v1/migrations/0003_v1_online_prices.sql", "utf8");
const rb3 = readFileSync("db/v1/rollback/0003_v1_online_prices.sql", "utf8");
describe("V1 schema 0003 — online price readings (static)", () => {
  it("hard caps are in the table: 10 $ and 20 products, provider closed by default", () => {
    expect(sql3).toMatch(/enabled boolean NOT NULL DEFAULT false/);
    expect(sql3).toMatch(
      /cap_cents integer NOT NULL DEFAULT 1000 CHECK \(cap_cents BETWEEN 0 AND 1000\)/,
    );
    expect(sql3).toMatch(
      /max_products integer NOT NULL DEFAULT 20 CHECK \(max_products BETWEEN 0 AND 20\)/,
    );
    expect(sql3).toContain("UNIQUE (provider, sku, day)");
  });
  it("a reading is an online price, in CAD, never a store price", () => {
    expect(sql3).toMatch(
      /kind text NOT NULL DEFAULT 'online_price_observed' CHECK \(kind = 'online_price_observed'\)/,
    );
    expect(sql3).toMatch(/currency text NOT NULL CHECK \(currency = 'CAD'\)/);
  });
  it("needs 0002, refuses a second install, server-only access", () => {
    expect(sql3).toContain("to_regclass('public.file_deletions') IS NULL");
    expect(sql3).not.toMatch(/GRANT[^;]*TO[^;]*(anon|authenticated)/i);
    expect(sql3).not.toMatch(/CREATE POLICY/i);
    for (const fn of [
      "v1_reserve_price_reading(text, text, integer, date)",
      "v1_settle_price_reading(uuid, integer, jsonb)",
    ]) {
      expect(sql3).toContain(
        `REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated`,
      );
      expect(sql3).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role`);
    }
  });
  it("rollback removes everything 0003 added, and does not touch 0001/0002 migrations", () => {
    for (const t of [
      "online_price_readings",
      "price_reading_reservations",
      "price_provider_budget",
    ])
      expect(rb3).toContain(`DROP TABLE IF EXISTS public.${t};`);
    expect(rb3).toContain("online_reading_id");
    expect(rb3).toMatch(/price_check_id SET NOT NULL/);
  });
});

const sql4 = readFileSync("db/v1/migrations/0004_v1_receipt_analysis.sql", "utf8");
const rb4 = readFileSync("db/v1/rollback/0004_v1_receipt_analysis.sql", "utf8");
describe("V1 schema 0004 — atomic receipt analysis (static)", () => {
  it("needs 0003, refuses a second install, one transaction", () => {
    expect(sql4).toContain("to_regclass('public.online_price_readings') IS NULL");
    expect(sql4).toContain("0004 déjà appliquée");
    expect(sql4.trim().startsWith("--")).toBe(true);
    expect(sql4).toMatch(/BEGIN;[\s\S]*COMMIT;\s*$/);
  });
  it("server only, never twice for the same receipt", () => {
    expect(sql4).toContain(
      "REVOKE ALL ON FUNCTION public.v1_save_receipt_analysis(uuid, jsonb) FROM PUBLIC, anon, authenticated",
    );
    expect(sql4).toContain(
      "GRANT EXECUTE ON FUNCTION public.v1_save_receipt_analysis(uuid, jsonb) TO service_role",
    );
    // Seul le contrôle de session (lecture seule) est accessible au navigateur.
    const grants = [...sql4.matchAll(/GRANT[^;]*TO[^;]*(anon|authenticated)[^;]*;/gi)].map(
      (m) => m[0],
    );
    expect(grants).toEqual([
      "GRANT EXECUTE ON FUNCTION public.receipt_session_active() TO authenticated, service_role;",
    ]);
    expect(sql4).toContain("RETURN 'already_analyzed'");
    expect(rb4).toContain("DROP FUNCTION IF EXISTS public.v1_save_receipt_analysis(uuid, jsonb)");
  });
  it("revoked sessions are refused: receipt_session_active checks auth.sessions (fail closed)", () => {
    expect(sql4).toMatch(
      /FUNCTION public\.receipt_session_active\(\) RETURNS boolean[\s\S]*auth\.sessions[\s\S]*not_after/,
    );
    expect(sql4).toContain(
      "GRANT EXECUTE ON FUNCTION public.receipt_session_active() TO authenticated, service_role",
    );
    expect(rb4).toContain("DROP FUNCTION IF EXISTS public.receipt_session_active()");
  });
});

const sql5 = readFileSync("db/v1/migrations/0005_v1_refund_declaration.sql", "utf8");
const rb5 = readFileSync("db/v1/rollback/0005_v1_refund_declaration.sql", "utf8");
describe("V1 schema 0005 — refund declared by the client (static)", () => {
  it("needs 0004, refuses a second install, one transaction, with rollback", () => {
    expect(sql5).toContain(
      "to_regprocedure('public.v1_save_receipt_analysis(uuid,jsonb)') IS NULL",
    );
    expect(sql5).toContain("0005 déjà appliquée");
    expect(sql5).toMatch(/BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(rb5).toContain(
      "DROP FUNCTION IF EXISTS public.v1_declare_refund(uuid, uuid, text, integer, text)",
    );
  });
  it("server only: nothing granted to the browser", () => {
    expect(sql5).toContain(
      "REVOKE ALL ON FUNCTION public.v1_declare_refund(uuid, uuid, text, integer, text) FROM PUBLIC, anon, authenticated",
    );
    expect([...sql5.matchAll(/GRANT[^;]*;/gi)].map((m) => m[0])).toEqual([
      "GRANT EXECUTE ON FUNCTION public.v1_declare_refund(uuid, uuid, text, integer, text) TO service_role;",
    ]);
  });
  it("received needs a proof and an amount at most what was paid; only the owner", () => {
    expect(sql5).toContain("WHERE id = p_opportunity AND user_id = p_user FOR UPDATE");
    expect(sql5).toContain("RETURN 'proof_required'");
    expect(sql5).toContain("RETURN 'amount_too_high'");
    expect(sql5).toMatch(
      /max_cents := w\.paid_unit_cents::bigint \* ceil\(coalesce\(w\.quantity, 1\)\)/,
    );
    // DealScan ne déclare jamais lui-même un remboursement ; aucun versement.
    expect(sql5).not.toMatch(/withdraw|payout|versement effectué/i);
  });
});

const sql6 = readFileSync("db/v1/migrations/0006_v1_refund_reminder.sql", "utf8");
const rb6 = readFileSync("db/v1/rollback/0006_v1_refund_reminder.sql", "utf8");
describe("V1 schema 0006 — in-app refund reminder (static)", () => {
  it("needs 0005, refuses a second install, one transaction, with rollback", () => {
    expect(sql6).toContain(
      "to_regprocedure('public.v1_declare_refund(uuid,uuid,text,integer,text)') IS NULL",
    );
    expect(sql6).toContain("0006 déjà appliquée");
    expect(sql6).toMatch(/BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(rb6).toContain("DROP FUNCTION IF EXISTS public.v1_refund_reminders(uuid)");
    // Le rollback n'efface aucune ligne.
    expect(rb6).not.toMatch(/DELETE/i);
    expect(rb6).toMatch(/NOT VALID/);
  });
  it("server only; database time; one reminder per declared request; no scheduler", () => {
    expect([...sql6.matchAll(/GRANT[^;]*;/gi)].map((m) => m[0])).toEqual([
      "GRANT EXECUTE ON FUNCTION public.v1_refund_reminders(uuid) TO service_role;",
    ]);
    expect(sql6).toContain("o.updated_at <= now() - interval '1 day'");
    expect(sql6).toContain("o.status = 'claim_in_progress'");
    expect(sql6).toContain("ON CONFLICT (dedupe_key) DO NOTHING");
    expect(sql6).not.toMatch(/cron|pg_net|http/i);
  });
});

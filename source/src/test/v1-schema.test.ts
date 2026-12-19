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

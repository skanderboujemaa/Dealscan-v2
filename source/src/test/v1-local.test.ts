// Phase V1-1 : socle local (données de départ et garde des modes simulés). Aucune base, aucun réseau.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isLocalSupabaseUrl, v1SimulationAllowed, v1SimulationRefusal } from "@/lib/v1/local-mode";
import { buildLocalSeedSql, LOCAL_ACCOUNTS, LocalSeedError } from "@/lib/v1/local-seed";

const lib = JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"));
const local = {
  DEALSCAN_V1_SIMULATION: "true",
  SUPABASE_URL: "http://127.0.0.1:54321",
  NODE_ENV: "development",
};

describe("simulated modes are local only", () => {
  it("allowed only with the flag, a local database and outside production", () => {
    expect(v1SimulationAllowed(local)).toBe(true);
    expect(v1SimulationRefusal({ ...local, DEALSCAN_V1_SIMULATION: "1" })).toBe(
      "simulation_disabled",
    );
    expect(v1SimulationRefusal({ ...local, NODE_ENV: "production" })).toBe("production");
    expect(v1SimulationRefusal({ ...local, SUPABASE_URL: "https://abc.supabase.co" })).toBe(
      "database_not_local",
    );
    expect(v1SimulationRefusal({ ...local, VITE_SUPABASE_URL: "https://abc.supabase.co" })).toBe(
      "database_not_local",
    );
    expect(v1SimulationRefusal({ ...local, SUPABASE_URL: undefined })).toBe("database_not_local");
  });
  it("only plain-http loopback counts as local", () => {
    for (const u of ["http://127.0.0.1:54321", "http://localhost:54321"])
      expect(isLocalSupabaseUrl(u)).toBe(true);
    for (const u of [
      "https://127.0.0.1.evil.com",
      "http://127.0.0.1.nip.io",
      "http://10.0.0.5:54321",
      "nonsense",
      "",
    ])
      expect(isLocalSupabaseUrl(u)).toBe(false);
  });
});

describe("local seed: Best Buy, its CA V4 policy, fictitious accounts", () => {
  const sql = buildLocalSeedSql(lib);
  it("loads Best Buy with the CA V4 policy and never automatic eligibility", () => {
    expect(sql).toContain("INSERT INTO public.merchants (name, aliases) VALUES ('Best Buy'");
    expect(sql).toContain("'DPL-CA-BESTBUY'");
    expect(sql).toContain("'confirmed_scope'");
    expect(sql).toContain('"automatic_eligibility_enabled":false');
    const forced = buildLocalSeedSql({
      ...lib,
      policies: lib.policies.map((p: { id: string }) =>
        p.id === "DPL-CA-BESTBUY" ? { ...p, automatic_eligibility_enabled: true } : p,
      ),
    });
    expect(forced).not.toContain('"automatic_eligibility_enabled":true');
  });
  it("fictitious accounts only, consent given, password hashed by the database", () => {
    for (const a of LOCAL_ACCOUNTS) expect(a.email).toMatch(/@example\.test$/);
    expect(sql).toContain("extensions.crypt(");
    expect(sql).toContain('"privacy_accepted":true');
  });
  it("refuses a non-fresh base, a base with real accounts, or a missing V1 schema", () => {
    expect(sql).toContain("données de départ déjà chargées");
    expect(sql).toContain("NOT LIKE '%@example.test'");
    expect(sql).toContain("appliquer d''abord 0001 à 0008");
  });
  it("refuses an unusable library", () => {
    expect(() => buildLocalSeedSql({})).toThrow(LocalSeedError);
    expect(() => buildLocalSeedSql({ policies: [] })).toThrow(LocalSeedError);
    const other = lib.policies.map((p: { id: string; policy_status: string }) =>
      p.id === "DPL-CA-BESTBUY" ? { ...p, policy_status: "to_confirm" } : p,
    );
    expect(() => buildLocalSeedSql({ ...lib, policies: other })).toThrow(/non confirmée/);
  });
  it("quotes values safely", () => {
    const evil = lib.policies.map((p: { id: string }) =>
      p.id === "DPL-CA-BESTBUY" ? { ...p, claim: "x'); DROP TABLE public.merchants; --" } : p,
    );
    expect(buildLocalSeedSql({ ...lib, policies: evil })).toContain("x''); DROP TABLE");
  });
});

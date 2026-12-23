import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
// Ces tests portent sur la page de l'ancien moteur : mode « legacy » (la page V1 a ses propres tests).
vi.mock("@/hooks/use-app-mode", () => ({ useAppMode: () => ({ ready: true, dataModel: "legacy", simulation: false }) }));
vi.mock("@/components/dealscan/app-shell", () => ({ AppShell: ({ children }: { children: ReactNode }) => <main>{children}</main>, EmptyState: () => null }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

import { planPolicyImport, policyImportSql, PolicyImportError, sqlText } from "@/lib/policy-import";
import { policiesQuery, type PolicyRow } from "@/lib/policies.queries";
import { policyStartLabel } from "@/lib/policy-labels";
import { translate, type Locale, type MessageKey } from "@/lib/i18n";
import { LocaleContext } from "@/hooks/use-locale";
import { Route as PolicyRoute } from "@/routes/politiques.$policyId";

type RawPolicy = Record<string, unknown> & { id: string; merchant: string; country: string; review_date: string | null; automatic_eligibility_enabled: boolean };
const raw = JSON.parse(readFileSync(resolve(__dirname, "../../data/policies/DealScan_CA_V4.json"), "utf8")) as { policies: RawPolicy[] } & Record<string, unknown>;
const clone = () => JSON.parse(JSON.stringify(raw)) as typeof raw;

afterEach(cleanup);

describe("CA V4 library", () => {
  const plan = planPolicyImport(raw);

  it("holds 43 valid policies with unique ids, 13 confirmed_scope and 30 to confirm", () => {
    expect(plan.report.total).toBe(43);
    expect(plan.report.valid).toBe(43);
    expect(plan.report.errors).toEqual([]);
    expect(new Set(plan.policies.map((p) => p.id)).size).toBe(43);
    expect(plan.report.by_status).toEqual({ confirmed_scope: 13, confirmed_with_review: 30 });
    expect(plan.merchants).toHaveLength(43);
    expect(plan.report.library_version).toBe("4.0");
    expect(plan.report.unknown_keys).toEqual({});
  });

  it("keeps automatic eligibility off for every policy, even when the file asks for it", () => {
    expect(plan.report.automatic_eligibility_enabled).toBe(0);
    const forced = clone();
    forced.policies.forEach((p) => (p.automatic_eligibility_enabled = true));
    const p2 = planPolicyImport(forced);
    expect(p2.policies.every((p) => p.automatic_eligibility_enabled === false)).toBe(true);
    const sql = policyImportSql(forced, p2);
    const stage = sql.split("\n").filter((l) => l.startsWith("INSERT INTO ds_policy_stage"));
    expect(stage).toHaveLength(43);
    expect(stage.join("\n")).not.toMatch(/"automatic_eligibility_enabled":true/);
    expect(sql).toContain("s.policy_status, false, true");
  });

  it("keeps null as unknown and never fills empty channels or missing exclusions", () => {
    const by = Object.fromEntries(plan.policies.map((p) => [p.id, p]));
    expect(by["DPL-CA-WALMART"]?.competitor_price).toBeNull();
    expect(by["DPL-CA-WALMART"]?.perishables).toBeNull();
    expect(by["DPL-CA-GAP"]?.exclusions).toBeNull();
    expect(by["DPL-CA-APPLE"]?.channels).toEqual([]);
    expect(by["DPL-CA-VISIONSELECTRONICS"]?.start).toBeNull();
    expect(by["DPL-CA-STAPLES"]?.own_price).toBeNull();
  });

  it("keeps the extra V4 rules, including the separate Linen Chest competitor guarantee", () => {
    const linen = plan.policies.find((p) => p.id === "DPL-CA-LINENCHEST");
    expect(linen).toMatchObject({ days: 30, max_adjustments: 1, competitor_days: 365, competitor_window: "one_year_calendar", competitor_bonus_fraction: 0.1 });
    expect(linen?.competitor_conditions).toHaveLength(5);
    expect(plan.policies.find((p) => p.id === "DPL-CA-LEE")?.excluded_regions).toEqual(["QC"]);
    expect(plan.policies.find((p) => p.id === "DPL-CA-STAPLES")?.electronics_days).toBe(14);
  });
});

describe("Policy import SQL", () => {
  it("is one idempotent transaction that keeps the raw file and refuses changed versions", () => {
    const sql = policyImportSql(raw);
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith("COMMIT;")).toBe(true);
    expect(sql).toContain("WHERE NOT EXISTS (SELECT 1 FROM public.policy_imports WHERE payload =");
    expect(sql).toContain("ON CONFLICT (external_id, version) DO NOTHING");
    expect(sql).toContain("RAISE EXCEPTION");
    const targets = new Set(sql.split("\n").flatMap((l) => [...l.matchAll(/^(?:INSERT INTO|UPDATE|DELETE FROM)\s+([\w.]+)/g)].map((m) => m[1])));
    expect([...targets].sort()).toEqual(["ds_policy_stage", "public.merchants", "public.policies", "public.policy_imports"]);
    expect(sql.match(/INSERT INTO ds_policy_stage VALUES/g)).toHaveLength(43);
  });

  it("escapes quotes and rejects NUL characters", () => {
    expect(sqlText("O'Neil")).toBe("'O''Neil'");
    expect(sqlText(null)).toBe("NULL");
    expect(() => sqlText("a\u0000b")).toThrow(PolicyImportError);
    const lib = clone();
    lib.policies[0]!.merchant = "Wal'; DROP TABLE policies; --";
    expect(policyImportSql(lib)).toContain("'Wal''; DROP TABLE policies; --'");
  });

  it("refuses invalid entries, duplicate ids and foreign countries", () => {
    const bad = clone();
    bad.policies[1]!.id = bad.policies[0]!.id;
    expect(() => policyImportSql(bad)).toThrow(/invalide/);
    const us = clone();
    us.policies[0]!.country = "US";
    expect(planPolicyImport(us).report.errors[0]?.message).toMatch(/pays US/);
    const bad2 = clone();
    bad2.policies[0]!.review_date = "10/12/2026";
    expect(() => policyImportSql(bad2)).toThrow(/date/);
    expect(() => planPolicyImport({ policies: "x" })).toThrow(PolicyImportError);
  });
});

describe("Policy start labels", () => {
  const t = (k: MessageKey, v?: Record<string, string | number>) => translate("fr", k, v);
  it("labels every V4 start and shows a missing start as unknown", () => {
    const starts = [...new Set(planPolicyImport(raw).policies.map((p) => p.start))];
    for (const s of starts) expect(policyStartLabel(t, s)).not.toMatch(/à partir de :/);
    expect(policyStartLabel(t, null)).toBe("point de départ inconnu");
    expect(policyStartLabel(t, "weird")).toBe("à partir de : weird");
  });
});

describe("Policy detail page with CA V4 data", () => {
  const rows: PolicyRow[] = planPolicyImport(raw).policies.map((p) => ({ id: p.id, externalId: p.id, merchant: p.merchant, country: p.country, status: p.policy_status, reviewDate: p.review_date ?? null, data: p }));
  const show = (id: string, locale: Locale = "fr") => {
    const qc = new QueryClient();
    qc.setQueryData(policiesQuery.queryKey, rows);
    vi.spyOn(PolicyRoute, "useParams").mockReturnValue({ policyId: id } as never);
    const Page = PolicyRoute.options.component!;
    return render(<QueryClientProvider client={qc}><LocaleContext.Provider value={locale}><Page /></LocaleContext.Provider></QueryClientProvider>);
  };
  const rowValue = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

  it("shows null fields as unknown for Walmart, never as no", () => {
    show("DPL-CA-WALMART");
    expect(rowValue("Prix d'un concurrent")).toBe("Inconnu");
    expect(rowValue("Produits périssables")).toBe("Inconnu");
    expect(rowValue("Mode de remboursement")).toBe("Inconnu");
    expect(rowValue("Baisse de son propre prix")).toBe("Oui");
  });

  it("shows empty channels and a missing start as unknown", () => {
    show("DPL-CA-VISIONSELECTRONICS");
    expect(rowValue("Canaux")).toBe("Inconnu");
    expect(rowValue("Délai")).toBe("30 jours point de départ inconnu");
    expect(rowValue("Délai membres")).toBe("60 jours");
  });

  it("shows the separate Linen Chest competitor guarantee in English", () => {
    show("DPL-CA-LINENCHEST", "en");
    const box = screen.getByRole("region", { name: "Separate competitor guarantee" });
    expect(within(box).getByText("Competitor window").nextElementSibling?.textContent).toBe("365 days · one year (calendar)");
    expect(within(box).getByText("Bonus on the difference").nextElementSibling?.textContent).toBe("10%");
    expect(within(box).getAllByRole("listitem")).toHaveLength(5);
  });
});

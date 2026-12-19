import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LocaleContext } from "@/hooks/use-locale";
import type { Locale } from "@/lib/i18n";
import { CostControlCenter } from "@/components/dealscan/cost-control-center";
import { MonitoringSelection } from "@/components/dealscan/monitoring-selection";
import type { CostControlRow } from "@/lib/cost-control";

afterEach(cleanup);
const wrap = (locale: Locale, node: React.ReactNode) => render(<LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>);
const rows = [{ day: "2026-12-01", provider: "unattributed", engine: "ocr", merchant: "unattributed", commercialCad: null, paidCad: null, status: "unknown", failed: false }] as unknown as CostControlRow[];

describe("Translated admin and pilot components", () => {
  it("renders the cost control center in English with the unattributed bucket translated", () => {
    wrap("en", <CostControlCenter rows={rows} generatedAt="2026-12-19T10:00:00Z" onRefresh={() => {}} refreshing={false} />);
    expect(screen.getByRole("heading", { name: "Cost control center" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(screen.getAllByRole("option", { name: "Unattributed" }).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/Actualiser|Fournisseur|Non attribué/);
  });

  it("renders the cost control center in French by default wording", () => {
    wrap("fr", <CostControlCenter rows={rows} generatedAt="2026-12-19T10:00:00Z" onRefresh={() => {}} refreshing />);
    expect(screen.getByRole("button", { name: "Actualisation…" })).toBeTruthy();
    expect(screen.getAllByRole("option", { name: "Non attribué" }).length).toBeGreaterThan(0);
  });

  it("renders the monitoring selection in English with CAD formatting", () => {
    wrap("en", <MonitoringSelection candidates={[{ id: "a", label: "MUG", paidCents: 1299, alreadyReserved: false, selectable: true }] as never} remaining={3} onReserve={async () => {}} />);
    expect(screen.getByText("Choose the products to monitor")).toBeTruthy();
    expect(screen.getByText("$12.99")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reserve 0 monitoring slots" })).toBeTruthy();
  });
});

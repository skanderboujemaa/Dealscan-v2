import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

import { buildHome, RECENT_RECEIPTS, type HomeReceiptRow } from "@/lib/home";
import { HomeSections } from "@/components/dealscan/home-sections";
import { LocaleContext } from "@/hooks/use-locale";
import type { Locale } from "@/lib/i18n";

afterEach(cleanup);
const NOW = new Date("2026-12-19T12:00:00Z");
const receipt = (id: string, over: Partial<HomeReceiptRow> = {}): HomeReceiptRow => ({ id, status: "monitoring", created_at: `2026-12-1${id}T10:00:00Z`, purchase_date: null, total_amount: 10, currency: "CAD", merchant: "Synthetic retailer", ...over });
const wallet = { potentialCents: 1250, toConfirmCents: 1000, eligibleCents: 250, claimInProgressCents: 0, receivedCents: 300 };
const empty = buildHome({ receipts: [], wallet: { potentialCents: 0, toConfirmCents: 0, eligibleCents: 0, claimInProgressCents: 0, receivedCents: 0 }, monitors: [], now: NOW });

describe("Home data", () => {
  it("counts receipts by state and keeps the 3 most recent, amounts in cents", () => {
    const h = buildHome({
      receipts: [receipt("1"), receipt("2", { status: "analyzing" }), receipt("3", { status: "failed" }), receipt("4", { total_amount: "106.45" as never, purchase_date: "2026-12-10" }), receipt("5", { total_amount: null })],
      wallet: null, monitors: null, now: NOW,
    });
    expect(h.receipts).toMatchObject({ total: 5, processing: 1, needsAction: 1 });
    expect(h.receipts?.recent.map((r) => r.id)).toEqual(["5", "4", "3"]);
    expect(h.receipts?.recent).toHaveLength(RECENT_RECEIPTS);
    expect(h.receipts?.recent[0]?.totalCents).toBeNull();
    expect(h.receipts?.recent[1]).toMatchObject({ totalCents: 10645, date: "2026-12-10" });
  });

  it("keeps an unreadable section null instead of zero", () => {
    expect(buildHome({ receipts: null, wallet: null, monitors: null })).toEqual({ receipts: null, potential: null, monitoring: null });
  });

  it("keeps potential and received apart", () => {
    const h = buildHome({ receipts: [], wallet, monitors: [], now: NOW });
    expect(h.potential).toEqual(wallet);
  });

  it("counts watches by state and announces only the earliest future check", () => {
    const h = buildHome({
      receipts: [], wallet: null, now: NOW,
      monitors: [
        { monitor: "active", nextCheckAt: "2026-12-20T11:00:00Z" },
        { monitor: "drop", nextCheckAt: "2026-12-19T15:00:00Z" },
        { monitor: "identifying", nextCheckAt: null },
        { monitor: "suspended_credits", nextCheckAt: "2026-12-18T11:00:00Z" },
        { monitor: "refresh_failed", nextCheckAt: null },
        { monitor: "expired", nextCheckAt: null },
      ],
    });
    expect(h.monitoring).toEqual({ watched: 2, drops: 1, identifying: 1, suspended: 1, problems: 1, nextCheckAt: "2026-12-19T15:00:00Z" });
    expect(buildHome({ receipts: [], wallet: null, monitors: [{ monitor: "active", nextCheckAt: "2026-12-18T00:00:00Z" }], now: NOW }).monitoring?.nextCheckAt).toBeNull();
  });
});

const show = (locale: Locale, data: ReturnType<typeof buildHome>) => render(<LocaleContext.Provider value={locale}><HomeSections data={data} /></LocaleContext.Provider>);

describe("Home sections", () => {
  it("shows the three empty states for a new user, with a scan button", () => {
    show("fr", empty);
    expect(screen.getByText("Aucun ticket pour l'instant")).toBeTruthy();
    expect(screen.getByText("Scanner un ticket")).toBeTruthy();
    expect(screen.getByText("Aucun potentiel pour l'instant")).toBeTruthy();
    expect(screen.getByText("Aucune surveillance en cours")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/0,00/);
  });

  it("shows an unreadable section as unavailable, never as 0 $", () => {
    show("fr", { receipts: null, potential: null, monitoring: null });
    expect(screen.getAllByText("Données indisponibles pour le moment.")).toHaveLength(3);
    expect(document.body.textContent).not.toMatch(/\d+,\d\d\s?\$/);
  });

  it("shows real data in English, potential apart from received", () => {
    show("en", buildHome({
      receipts: [receipt("1", { purchase_date: "2026-12-11", total_amount: 106.45 })], wallet,
      monitors: [{ monitor: "active", nextCheckAt: "2026-12-20T11:00:00Z" }, { monitor: "drop", nextCheckAt: null }], now: NOW,
    }));
    expect(screen.getByText("1 receipt")).toBeTruthy();
    expect(screen.getByText("$106.45")).toBeTruthy();
    const pot = screen.getByRole("region", { name: "Potential" });
    expect(within(pot).getByText("$12.50")).toBeTruthy();
    expect(within(pot).getByText("A potential amount is not a received refund.")).toBeTruthy();
    expect(within(pot).getByText("Received").nextElementSibling?.textContent).toBe("$3.00");
    const mon = screen.getByRole("region", { name: "Active monitoring" });
    expect(within(mon).getByText("2 products monitored")).toBeTruthy();
    expect(within(mon).getByText("1 price drop spotted")).toBeTruthy();
    expect(within(mon).getByText(/^Next check: /)).toBeTruthy();
  });
});

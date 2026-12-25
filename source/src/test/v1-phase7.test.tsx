// Phase 7 : Price Protect SIMULÉ — Code 128 maison, données, choix définitif, coupon plein écran, « Mes coupons ».
import { readFileSync, readdirSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const fns = vi.hoisted(() => ({
  choose: vi.fn(),
  getEvent: vi.fn(),
  list: vi.fn(),
  markUsed: vi.fn(),
  local: vi.fn(async () => ({ local: null as null | { name: string; url: string } })),
}));
vi.mock("@/lib/v1/protect-v1.functions", () => ({
  chooseProtectV1: fns.choose,
  getMyProtectEventV1: fns.getEvent,
  listMyProtectV1: fns.list,
  markRewardUsedV1: fns.markUsed,
  getLocalBrandV1: fns.local,
  simulatePriceProtectV1: vi.fn(),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "u1" }, loading: false }) }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children, ...p }: { children: ReactNode }) => <a {...(p as object)}>{children}</a>,
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleContext } from "@/hooks/use-locale";
import { translate, type Locale } from "@/lib/i18n";
import { fr } from "@/locales/fr";
import { en } from "@/locales/en";
import {
  CODE128_PATTERNS,
  code128Bars,
  code128Modules,
  code128Values,
  Code128Error,
} from "@/lib/v1/code128";
import {
  couponBonusCents,
  localBrandName,
  pickLocalBrand,
  REWARD_CACHE_PREFIX,
  toBrand,
  toEvent,
  toReward,
  type CachedReward,
  type ProtectEvent,
} from "@/lib/v1/protect-v1";
import { clearCachedRewards, readCachedRewards, saveCachedRewards } from "@/lib/v1/protect-cache";
import { chooseProtect, markRewardUsed, simulatePriceProtect } from "@/lib/v1/protect-v1.server";
import { DEMO_BRAND, DEMO_PROTECT_OFFER } from "@/lib/v1/local-seed";
import { MyCouponsV1, ProtectChoiceScreen, RewardFullScreen } from "@/components/v1/protect-v1";
import { notificationKeys, toV1Notification } from "@/lib/v1/notifications-v1";

const read = (p: string) => readFileSync(p, "utf8");
const sql = read("db/v1/migrations/0009_v1_price_protect.sql");
const rb = read("db/v1/rollback/0009_v1_price_protect.sql");
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

function wrap(node: ReactNode, locale: Locale = "fr") {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>
    </QueryClientProvider>,
  );
}

describe("Code 128 (own module, no dependency)", () => {
  it("has the 107 standard symbols: 11 modules each (stop 13), 3 bars with an even total width", () => {
    expect(CODE128_PATTERNS).toHaveLength(107);
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    CODE128_PATTERNS.forEach((p, i) => {
      const w = [...p].map(Number);
      expect(
        w.every((x) => x >= 1 && x <= 4),
        `${i}`,
      ).toBe(true);
      expect(
        w.reduce((a, b) => a + b, 0),
        `${i}`,
      ).toBe(i === 106 ? 13 : 11);
      const bars = w.filter((_, k) => k % 2 === 0).reduce((a, b) => a + b, 0);
      expect(bars % 2, `${i}`).toBe(0);
    });
  });
  it("start B, data, checksum modulo 103, stop", () => {
    // Exemple classique « Wikipedia » : somme de contrôle 88.
    expect(code128Values("Wikipedia")).toEqual([104, 55, 73, 75, 73, 80, 69, 68, 73, 65, 88, 106]);
    const v = code128Values("FICTIF-C-00000001");
    expect(v[0]).toBe(104);
    expect(v.at(-1)).toBe(106);
  });
  it("is deterministic, with quiet zones and starting on a bar", () => {
    const text = "FICTIF-C-00000001";
    const m = code128Modules(text);
    expect(m).toEqual(code128Modules(text));
    expect(m).toHaveLength(10 + 11 * (text.length + 2) + 13 + 10);
    expect(m.slice(0, 10).some(Boolean)).toBe(false);
    expect(m[10]).toBe(true);
    expect(m.slice(-10).some(Boolean)).toBe(false);
    expect(code128Bars(text).reduce((a, b) => a + b.w, 0)).toBe(m.filter(Boolean).length);
  });
  it("refuses empty, too long or non-ASCII text", () => {
    expect(() => code128Values("")).toThrow(Code128Error);
    expect(() => code128Values("é")).toThrow(Code128Error);
    expect(() => code128Values("x".repeat(49))).toThrow(Code128Error);
  });
  it("no barcode package was added (bun.lock untouched)", () => {
    const pkg = read("package.json");
    expect(pkg).not.toMatch(/barcode|jsbarcode|bwip/i);
    expect(read("src/lib/v1/code128.ts")).not.toMatch(/from "(?!\.)/);
  });
});

describe("0009 (static)", () => {
  it("guards order and double install; everything written through service_role functions", () => {
    expect(sql).toContain("appliquer d''abord 0001 à 0008");
    expect(sql).toContain("0009 déjà appliquée");
    for (const f of [
      "v1_simulate_price_protect",
      "v1_choose_protect",
      "v1_mark_reward_used",
      "v1_expire_rewards",
    ])
      expect(sql).toMatch(
        new RegExp(
          `CREATE FUNCTION public\\.${f}\\([^)]*\\)[^;]*SECURITY DEFINER SET search_path = ''`,
        ),
      );
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated");
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]* TO authenticated/);
  });
  it("final and idempotent choice; budget reserved under a lock and capped", () => {
    expect(sql).toContain("FOR UPDATE");
    expect(sql).toContain("'already_chosen'");
    expect(sql).toContain("'unchanged'");
    expect(sql).toContain("CHECK (reserved_cents <= budget_cents)");
    expect(sql).toContain("o.reserved_cents + o.coupon_cents > o.budget_cents");
    expect(sql).toContain("UNIQUE (offer_id, receipt_item_id)");
    expect(sql).toMatch(/event_id uuid NOT NULL UNIQUE/);
  });
  it("no chance in the flow: codes come from a sequence and are clearly fictitious", () => {
    const fnBodies = sql.slice(sql.indexOf("CREATE FUNCTION public.v1_simulate_price_protect"));
    expect(fnBodies).not.toMatch(/random\(|gen_random|uuid_generate/);
    expect(sql).toContain("nextval('public.protection_code_seq')");
    expect(sql).toContain("CHECK (code ~ '^FICTIF-[CG]-[0-9]{8}$')");
    expect(sql).toContain("ORDER BY o2.created_at, o2.id LIMIT 1");
  });
  it("products matched by SKU, never by name; offers are simulated only", () => {
    expect(sql).toContain("p.sku = it.sku");
    expect(sql).toContain("simulated boolean NOT NULL DEFAULT true CHECK (simulated)");
  });
  it("Loi 25: export includes events and rewards; deleted with the account", () => {
    expect(sql).toContain("'protection_events'");
    expect(sql).toContain("'protection_rewards'");
    expect(
      sql.match(/user_id uuid NOT NULL REFERENCES auth\.users\(id\) ON DELETE CASCADE/g),
    ).toHaveLength(2);
  });
  it("rollback removes 0009 and restores the 0002 export", () => {
    expect(rb).toContain("DROP TABLE IF EXISTS public.protection_rewards");
    expect(rb).toContain("DROP FUNCTION IF EXISTS public.v1_choose_protect");
    expect(rb).toContain("CREATE OR REPLACE FUNCTION public.v1_export_user");
    expect(rb).not.toContain("protection_rewards x");
  });
  it("applied migrations are untouched (0002 still has its own export)", () => {
    expect(read("db/v1/migrations/0002_v1_privacy.sql")).not.toContain("protection");
  });
});

describe("demo brand: fictitious only", () => {
  it("is named Marque Test, with a fictitious logo shipped in the repo", () => {
    expect(DEMO_BRAND.name).toBe("Marque Test");
    expect(readdirSync("public/brands")).toEqual(["marque-test.svg"]);
    expect(read("public/brands/marque-test.svg")).toContain("Logo fictif Marque Test");
  });
  it("the local brand folder is ignored by git (only its README is kept)", () => {
    const gi = read(".gitignore");
    expect(gi).toContain("public/brands-local/*");
    expect(gi).toContain("!public/brands-local/README.md");
  });
  it("offer: $10 drop → $8 gift card or $10 coupon ($8 + $2 bonus), 14 days, SKU of the demo receipt", () => {
    expect(DEMO_PROTECT_OFFER).toMatchObject({
      windowDays: 14,
      dropCents: 1000,
      giftCardCents: 800,
      couponCents: 1000,
    });
    expect(couponBonusCents(DEMO_PROTECT_OFFER)).toBe(200);
    expect(DEMO_PROTECT_OFFER.product.sku).toMatch(/^9900/);
  });
  it("local banner: file name becomes the displayed name; first valid file by name", () => {
    expect(localBrandName("Ma-Marque_Locale.jpg")).toBe("Ma Marque Locale");
    expect(localBrandName("README.md")).toBeNull();
    expect(localBrandName(".hidden.png")).toBeNull();
    expect(localBrandName("anim.gif")).toBeNull();
    expect(pickLocalBrand(["README.md", "Zeta.webp", "Alpha.SVG"])).toEqual({
      file: "Alpha.SVG",
      name: "Alpha",
    });
    expect(pickLocalBrand(["README.md"])).toBeNull();
  });
});

describe("rows read from the database", () => {
  const event = {
    id: "e1",
    product_label: "CASQUE SANS FIL DEMO",
    drop_cents: 1000,
    gift_card_cents: 800,
    coupon_cents: 1000,
    drop_on: "2027-01-10",
    choice: null,
    protection_offers: {
      coupon_valid_days: 30,
      brands: {
        name: "Marque Test",
        logo_path: "/brands/marque-test.svg",
        accent_color: "#0F766E",
        is_demo: true,
      },
      protection_offer_products: [{ label: "CASQUE SANS FIL DEMO" }],
    },
    protection_rewards: [],
  };
  it("keeps valid values only", () => {
    expect(toEvent(event)).toMatchObject({
      id: "e1",
      couponCents: 1000,
      products: ["CASQUE SANS FIL DEMO"],
      reward: null,
    });
    expect(
      toBrand({ name: "X", logo_path: "https://evil.test/x.png", accent_color: "red" }),
    ).toMatchObject({
      logoPath: null,
      accentColor: "#334155",
    });
    expect(
      toReward({
        id: "r",
        kind: "coupon",
        value_cents: 1000,
        code: "REAL-123",
        status: "available",
      }),
    ).toBeNull();
    expect(toEvent({ ...event, drop_cents: 0 })).toBeNull();
  });
  it("notification: brand and amount, links to the choice screen", () => {
    const n = toV1Notification({
      id: "n",
      kind: "price_protect",
      params: { dropCents: 1000 },
      receipt_id: null,
      protection_event_id: "e1",
      protection_events: { protection_offers: { brands: { name: "Marque Test", is_demo: true } } },
      read_at: null,
      created_at: "2027-01-10T15:00:00Z",
    })!;
    expect(n).toMatchObject({
      kind: "price_protect",
      potentialCents: 1000,
      protectEventId: "e1",
      brand: { name: "Marque Test", isDemo: true },
    });
    expect(
      translate("fr", notificationKeys(n).title, { brand: "Marque Test", amount: "10,00 $" }),
    ).toBe("Marque Test a baissé de 10,00 $\u00a0: choisis ton avantage");
  });
});

describe("server refuses outside local simulation (no call made)", () => {
  const admin = { rpc: vi.fn() } as never;
  it("simulate, choose and mark used", async () => {
    expect(await simulatePriceProtect(admin, "u", { itemId: "i", dayOffset: 0 }, {})).toEqual({
      status: "simulation_disabled",
      eventId: null,
    });
    expect(await chooseProtect(admin, "u", { eventId: "e", choice: "coupon" }, {})).toMatchObject({
      status: "simulation_disabled",
    });
    expect(await markRewardUsed(admin, "u", "r", {})).toBe("simulation_disabled");
    expect((admin as unknown as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
  });
});

const EVENT: ProtectEvent = {
  id: "11111111-1111-4111-8111-111111111111",
  brand: {
    name: "Marque Test",
    logoPath: "/brands/marque-test.svg",
    accentColor: "#0F766E",
    isDemo: true,
  },
  productLabel: "CASQUE SANS FIL DEMO",
  products: ["CASQUE SANS FIL DEMO"],
  dropCents: 1000,
  giftCardCents: 800,
  couponCents: 1000,
  couponValidDays: 30,
  dropOn: "2027-01-10",
  choice: null,
  reward: null,
};
const REWARD = {
  id: "22222222-2222-4222-8222-222222222222",
  kind: "coupon" as const,
  valueCents: 1000,
  code: "FICTIF-C-00000001",
  status: "available" as const,
  expiresOn: "2027-02-09",
  usedAt: null,
};

describe("choice screen", () => {
  it("shows the net amount, the conditions and 'final' before any click (FR)", async () => {
    fns.getEvent.mockResolvedValue({ event: EVENT });
    wrap(<ProtectChoiceScreen eventId={EVENT.id} />);
    await screen.findByTestId("v1-protect-choice");
    const txt = screen
      .getByTestId("v1-protect-choice")
      .textContent!.replace(/[\u00a0\u202f]/g, " ");
    expect(txt).toContain("Marque Test a baissé de 10,00 $ : choisis ton avantage");
    expect(txt).toContain("8,00 $ en carte cadeau de l'enseigne");
    expect(txt).toContain("Baisse de 10,00 $, tu reçois 8,00 $ nets.");
    expect(txt).toContain("10,00 $ sur les produits Marque Test");
    expect(txt).toContain("8,00 $ + 2,00 $ de bonus de la marque.");
    expect(txt).toContain("Produits visés : CASQUE SANS FIL DEMO");
    expect(txt).toContain("Expire 30 jours après ton choix.");
    expect(screen.getByTestId("v1-protect-final").textContent).toBe("Ce choix est définitif.");
  });
  it("one click on the coupon saves it (no extra confirmation) and opens the code full screen", async () => {
    fns.getEvent
      .mockResolvedValueOnce({ event: EVENT })
      .mockResolvedValue({ event: { ...EVENT, choice: "coupon", reward: REWARD } });
    fns.choose.mockResolvedValue({ status: "saved", rewardId: REWARD.id });
    wrap(<ProtectChoiceScreen eventId={EVENT.id} />);
    fireEvent.click(await screen.findByTestId("v1-choose-coupon"));
    const full = await screen.findByTestId("v1-reward-fullscreen");
    expect(fns.choose).toHaveBeenCalledTimes(1);
    expect(fns.choose).toHaveBeenCalledWith({ data: { eventId: EVENT.id, choice: "coupon" } });
    expect(full.querySelector("[data-testid=v1-barcode]")).toBeTruthy();
    expect(
      screen.getAllByText("COUPON FICTIF, NON VALIDE EN MAGASIN").length,
    ).toBeGreaterThanOrEqual(2);
    expect(readCachedRewards("u1").map((r) => r.code)).toEqual(["FICTIF-C-00000001"]);
  });
  it("gift card: text code only (no barcode), stored for My coupons (EN)", async () => {
    const gift = {
      ...REWARD,
      kind: "gift_card" as const,
      valueCents: 800,
      code: "FICTIF-G-00000002",
      expiresOn: null,
    };
    fns.getEvent
      .mockResolvedValueOnce({ event: EVENT })
      .mockResolvedValue({ event: { ...EVENT, choice: "gift_card", reward: gift } });
    fns.choose.mockResolvedValue({ status: "saved", rewardId: gift.id });
    wrap(<ProtectChoiceScreen eventId={EVENT.id} />, "en");
    expect((await screen.findByTestId("v1-protect-final")).textContent).toBe(
      "This choice is final.",
    );
    fireEvent.click(screen.getByTestId("v1-choose-gift"));
    await screen.findByTestId("v1-protect-chosen");
    expect(screen.queryByTestId("v1-reward-fullscreen")).toBeNull();
    expect(screen.queryByTestId("v1-barcode")).toBeNull();
    expect(screen.getByText("FICTIF-G-00000002")).toBeTruthy();
    expect(screen.getByText("Expiry: unknown")).toBeTruthy();
    expect(readCachedRewards("u1")[0]?.kind).toBe("gift_card");
  });
  it("a local banner replaces the demo brand name and is shown full width", async () => {
    fns.local.mockResolvedValue({
      local: { name: "Ma Marque", url: "/brands-local/Ma-Marque.jpg" },
    });
    fns.getEvent.mockResolvedValue({ event: EVENT });
    wrap(<ProtectChoiceScreen eventId={EVENT.id} />);
    const banner = await screen.findByTestId("v1-brand-banner");
    expect(banner.querySelector("img")?.getAttribute("src")).toBe("/brands-local/Ma-Marque.jpg");
    // Bannière à fond plein : pleine largeur, proportions de l'image (son propre fond, aucun fond supposé transparent).
    expect(banner.querySelector("img")?.className).toMatch(/h-auto.*w-full/);
    await waitFor(() =>
      expect(screen.getByTestId("v1-protect-choice").textContent).toContain("Ma Marque a baissé"),
    );
  });
});

describe("full-screen code", () => {
  const cached: CachedReward = {
    ...REWARD,
    brandName: "Marque Test",
    accentColor: "#0F766E",
    products: ["CASQUE SANS FIL DEMO"],
  };
  beforeEach(() =>
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}")),
  );
  it("white background, barcode, fictive mention, no network; keeps the screen on when possible", async () => {
    const release = vi.fn(async () => undefined);
    const request = vi.fn(async () => ({ release }));
    Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
    const onClose = vi.fn();
    const r = wrap(<RewardFullScreen reward={cached} onClose={onClose} />);
    const full = screen.getByTestId("v1-reward-fullscreen");
    expect(full.className).toContain("bg-white");
    expect(screen.getByTestId("v1-reward-code").textContent).toBe("FICTIF-C-00000001");
    expect(screen.getAllByTestId("v1-fictive-notice")).toHaveLength(2);
    await waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
    expect(globalThis.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(onClose).toHaveBeenCalled();
    r.unmount();
    await waitFor(() => expect(release).toHaveBeenCalled());
    Object.defineProperty(navigator, "wakeLock", { value: undefined, configurable: true });
  });
  it("works without the Wake Lock API", () => {
    wrap(<RewardFullScreen reward={cached} onClose={() => undefined} />, "en");
    expect(screen.getAllByText("FICTITIOUS COUPON, NOT VALID IN STORE")).toHaveLength(2);
  });
});

describe("My coupons (Wallet)", () => {
  it("pending choice, then coupons with status, products, expiry and 'Mark as used'", async () => {
    fns.list.mockResolvedValue({
      events: [
        { ...EVENT, id: "a" },
        { ...EVENT, id: "b", choice: "coupon", reward: REWARD },
      ],
    });
    fns.markUsed.mockResolvedValue({ status: "saved" });
    wrap(<MyCouponsV1 />);
    await screen.findByTestId("v1-protect-pending");
    expect(screen.getByText("Choix à faire : carte cadeau ou coupon")).toBeTruthy();
    const card = screen.getByTestId("v1-reward-card");
    expect(card.textContent).toContain("Disponible");
    expect(card.textContent).toContain("Produits visés : CASQUE SANS FIL DEMO");
    expect(card.textContent).toContain("Expire le");
    await waitFor(() => expect(readCachedRewards("u1")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Marquer comme utilisé" }));
    await waitFor(() =>
      expect(fns.markUsed).toHaveBeenCalledWith({ data: { rewardId: REWARD.id } }),
    );
    // Phase 9 : le coupon actif mis en avant porte le bouton « Utiliser » (ouvre le code) — sélecteur seulement.
    fireEvent.click(screen.getByRole("button", { name: "Utiliser" }));
    expect(screen.getByTestId("v1-reward-fullscreen")).toBeTruthy();
  });
  it("the Wallet has two sections, Savings and Coupons, and no sixth tab", () => {
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w).toContain('t("v1.wallet.sectionSavings")');
    expect(w).toContain("<MyCouponsV1 />");
    expect(read("src/components/dealscan/app-shell.tsx").match(/\{ to: "\//g)).toHaveLength(5);
  });
});

describe("local copies of codes", () => {
  it("keeps only fictitious codes and is erased at sign-out / deletion", () => {
    saveCachedRewards("u1", [
      { ...REWARD, brandName: "B", accentColor: "#000000", products: [] },
      { ...REWARD, id: "x", code: "REAL-1", brandName: "B", accentColor: "#000000", products: [] },
    ]);
    window.localStorage.setItem("other", "keep");
    expect(readCachedRewards("u1")).toHaveLength(1);
    clearCachedRewards();
    expect(window.localStorage.getItem(`${REWARD_CACHE_PREFIX}u1`)).toBeNull();
    expect(window.localStorage.getItem("other")).toBe("keep");
    expect(read("src/components/v1/profile-v1.tsx").match(/clearCachedRewards\(\)/g)?.length).toBe(
      2,
    );
  });
});

describe("phase 7 texts", () => {
  const keys = Object.keys(fr).filter((k) =>
    /^v1\.(protect|notif\.price_protect|wallet\.section)/.test(k),
  );
  it("exist in French and English", () => {
    expect(keys.length).toBeGreaterThan(40);
    for (const k of keys) expect((en as Record<string, string>)[k], k).toBeTruthy();
  });
  it("never say refunded, eligible, or that a coupon is real", () => {
    for (const k of keys) {
      const all = `${translate("fr", k as never)} ${translate("en", k as never)}`;
      expect(all, k).not.toMatch(/rembours|admissible|refund|eligible/i);
    }
    expect(fr["v1.protect.fictive"]).toBe("COUPON FICTIF, NON VALIDE EN MAGASIN");
    expect(fr["v1.protect.final"]).toBe("Ce choix est définitif.");
  });
});

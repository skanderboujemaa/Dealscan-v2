// Phase 9 — refonte du design « Direction B » : uniquement l'apparence. Ces tests gardent les garde-fous visuels
// (jetons à un seul endroit, aucune police distante, mouvement coupé, accessibilité de la mascotte).
import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { LocaleContext } from "@/hooks/use-locale";
import type { Locale } from "@/lib/i18n";
import { fr } from "@/locales/fr";
import { en } from "@/locales/en";
import { StarBadge, Tiki } from "@/components/dealscan/design-b";

const read = (f: string) => readFileSync(f, "utf8");
const wrap = (node: ReactNode, locale: Locale = "fr") =>
  render(<LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>);
afterEach(cleanup);

describe("A. tokens, fonts, motion", () => {
  const css = read("src/styles.css");
  it("palette defined once, in styles.css", () => {
    for (const hex of [
      "#f2efff",
      "#d6ceff",
      "#dcd6fa",
      "#6c47ff",
      "#4a2fd1",
      "#ffc93c",
      "#d9a21a",
      "#fff1c2",
      "#14b8a6",
      "#0e8f82",
      "#0e7a70",
      "#ddf6f2",
      "#1b1640",
      "#5a5683",
      "#ff5c7a",
      "#ff9db0",
      "#2bc48a",
      "#e6dfff",
    ])
      expect(css.toLowerCase()).toContain(hex);
    expect(css).toContain("linear-gradient(160deg, #7c5cff 0%, #6c47ff 55%, #5a38f0 100%)");
    expect(css).toContain("border-radius: 36px 36px 36px 80px");
    expect(css).toContain("0 8px 0 var(--ds-violet-dark), inset 0 3px 0 rgba(255, 255, 255, 0.22)");
    expect(css).toContain("border-radius: 100px 100px 20px 20px");
  });
  it("no remote font or CDN (Sora / Inter from the device, else the system stack)", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).not.toMatch(/fonts\.googleapis|fonts\.gstatic|cdn\./);
    expect(css).not.toMatch(/@import\s+url\(|https?:\/\//);
    expect(css).toMatch(/"Sora", ui-sans-serif, system-ui/);
    expect(css).toMatch(/"Inter", ui-sans-serif, system-ui/);
  });
  it("every animation stops with prefers-reduced-motion", () => {
    expect(css).toMatch(/@keyframes ds-bob[\s\S]*@keyframes ds-drift[\s\S]*@keyframes ds-wobble/);
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-iteration-count: 1 !important/,
    );
    expect(css).toContain("animation: ds-bob 1.6s");
    expect(css).toContain("animation: ds-drift 1.8s");
  });
});

describe("A. Tiki mascot", () => {
  it("is an image with a translated label, smile by default, party with raised arms", () => {
    wrap(<Tiki />);
    expect(screen.getByRole("img", { name: fr["design.tiki"] }).getAttribute("data-mood")).toBe(
      "sourire",
    );
    cleanup();
    const { container } = wrap(<Tiki mood="fête" />, "en");
    expect(screen.getByRole("img", { name: en["design.tiki"] }).getAttribute("data-mood")).toBe(
      "fête",
    );
    expect(container.innerHTML).toContain("M46 56 Q60 76 74 56 Z");
    expect(container.innerHTML).toContain("M98 62 Q114 52 112 30");
  });
  it("optional coin; same body path as the spec", () => {
    const { container } = wrap(<Tiki coin />);
    expect(container.querySelector("svg")?.getAttribute("viewBox")).toBe("0 0 130 128");
    expect(container.innerHTML).toContain(
      "M22 14 Q22 6 30 6 H90 Q98 6 98 14 V118 L90 110 L82 118 L74 110 L66 118 L58 110 L50 118 L42 110 L34 118 L26 110 L22 118 Z",
    );
    expect(container.querySelectorAll("circle").length).toBe(5);
  });
  it("never in the admin nor on refused-reading / error screens", () => {
    for (const f of [
      "src/components/v1/admin-corrections-v1.tsx",
      "src/routes/admin.corrections.tsx",
      "src/routes/admin.couts.tsx",
      "src/components/v1/checks-v1.tsx",
    ])
      expect(read(f)).not.toMatch(/<Tiki|Confetti|FloatingCoins/);
  });
  it("star badge: 12 points, decorative polygon hidden from screen readers", () => {
    const { container } = wrap(<StarBadge>+2 $</StarBadge>);
    const pts = container.querySelector("polygon")!.getAttribute("points")!.split(" ");
    expect(pts).toHaveLength(24);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("A. bottom bar", () => {
  const shell = read("src/components/dealscan/app-shell.tsx");
  it("5 tabs, Scanner in the middle as the big raised yellow round button", () => {
    const order = [...shell.matchAll(/\{ to: "([^"]+)", label: "(nav\.[a-z]+)"/g)].map((m) => m[2]);
    expect(order).toEqual(["nav.home", "nav.tickets", "nav.scanner", "nav.wallet", "nav.policies"]);
    expect(shell).toContain('data-testid="nav-scanner"');
    expect(shell).toMatch(/h-\[68px\] w-\[68px\][^"]*rounded-full[^"]*bg-ds-yellow/);
    expect(shell).toContain("h-[70px]");
  });
});

describe("B. home, scanner, receipts (style only)", () => {
  it("home hero: slogan word highlighted in yellow from the same texts, note right after, yellow scan button", () => {
    const kit = read("src/components/dealscan/design-b.tsx");
    expect(kit).toMatch(
      /t\("scanner\.headline"\)[\s\S]*text-ds-yellow[\s\S]*<Squiggle \/>[\s\S]*data-testid="slogan-note"[^>]*>\s*\{t\("scanner\.lead"\)\}/,
    );
    expect(fr["scanner.headlineAccent"]).toContain(fr["design.heroWord"]);
    expect(en["scanner.headlineAccent"]).toContain(en["design.heroWord"]);
    expect(read("src/components/v1/wallet-v1.tsx")).toContain(
      "<SloganHero action={<ScanLinkButton />} />",
    );
  });
  it("possible drop card shows the tilted yellow « $ » badge instead of the old icon", () => {
    expect(read("src/components/v1/wallet-v1.tsx")).toMatch(
      /isPossible\(o\.status\) \? <DollarBadge/,
    );
    expect(read("src/components/dealscan/design-b.tsx")).toContain("rotate(-6deg)");
  });
  it("brand banner: local file if present, else a neutral « Brand banner » frame (never a committed logo)", () => {
    const ui = read("src/components/v1/protect-v1.tsx");
    expect(ui).toContain('data-testid="v1-brand-banner-placeholder"');
    expect(ui).toContain('t("design.bannerPlaceholder")');
    expect(fr["design.bannerPlaceholder"]).toBe("Bannière de la marque");
    expect(en["design.bannerPlaceholder"]).toBe("Brand banner");
  });
  it("status chips: « Reading complete » soft green, every other status neutral blue-grey (no orange)", () => {
    const ui = read("src/components/v1/receipts-v1.tsx");
    expect(ui).toContain('success: "ds-chip ds-chip-success"');
    expect(ui).toContain('warning: "ds-chip ds-chip-neutral"');
    expect(ui).toMatch(
      /i\.watch\?\.status === "active" \? "ds-chip ds-chip-watch" : "ds-chip ds-chip-muted"/,
    );
    expect(ui).not.toMatch(/bg-warning\/15/);
  });
  it("refused reading: neutral title, « Retake the photo », no mascot", () => {
    const ui = read("src/components/v1/receipts-v1.tsx");
    expect(ui).toMatch(
      /canRetakePhoto\(r\.status, r\.failureCode\)\s*\? t\(receiptStatusKey\(r\.status, r\.failureCode\)\)/,
    );
    expect(ui).not.toMatch(/<Tiki|Confetti/);
  });
});

describe("C. Price Protect, congratulations, coupon, Wallet (style only)", () => {
  const ui = read("src/components/v1/protect-v1.tsx");
  it("choice: teal brand card, arched banner, star « +bonus », big teal amount, « Instant coupon », violet button", () => {
    expect(ui).toContain(
      'className="ds-brand-card relative p-3 pt-4" data-testid="v1-coupon-offer"',
    );
    expect(ui).toMatch(/<BrandBanner banner=\{display\.banner\} name=\{display\.name\} arch \/>/);
    expect(ui).toMatch(/StarBadge[\s\S]*v1\.protect\.bonusOffered/);
    expect(ui).toMatch(/text-\[54px\] leading-none text-ds-teal-text/);
    expect(fr["v1.protect.chooseCoupon"]).toBe("Choisir mes {amount} {brand}");
    expect(fr["v1.protect.mention"]).toBe(
      "Baisse possible, à confirmer en magasin. Valable dans les {days} jours suivant l'achat.",
    );
    expect(en["v1.protect.mention"]).toContain("to confirm in store");
  });
  it("congratulations right after the coupon choice: white and yellow letters only, still fictive code and mention", () => {
    expect(ui).toMatch(/if \(party\)[\s\S]*ds-rays[\s\S]*<Tiki size=\{120\} mood="fête"/);
    expect(ui).toMatch(
      /<span className="text-white">\{t\("v1\.protect\.bravoWord"\)\}<\/span>\s*<span className="text-ds-yellow">/,
    );
    expect(ui).toMatch(
      /if \(party\)[\s\S]*<FictiveNotice \/>[\s\S]*<Barcode value=\{reward\.code\}[\s\S]*<FictiveNotice \/>/,
    );
    expect(`${fr["v1.protect.bravo"]} ${en["v1.protect.bravo"]}`).toBe("Bravo ! Well done!");
  });
  it("Wallet: two tabs Savings / Coupons with the yellow count, tip bubble with Tiki", () => {
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w).toContain('role="tablist"');
    expect(w).toMatch(/data-testid="v1-wallet-tab-coupons"[\s\S]*bg-ds-yellow/);
    expect(w).toContain('data-testid="v1-wallet-tip"');
    expect(`${fr["v1.wallet.tip"]} ${en["v1.wallet.tip"]}`).not.toMatch(
      /rembours|refund|admissible|eligible|récup/i,
    );
  });
  it("new texts exist in FR and EN and never promise money", () => {
    const keys = Object.keys(fr).filter(
      (k) =>
        k.startsWith("design.") ||
        /^v1\.(protect\.(bonusOffered|instantCoupon|chooseCoupon|mention|bravo|seeCoupon|findInCoupons|use)|wallet\.(usedTitle|expiredTitle|tip|couponsCount))/.test(
          k,
        ),
    );
    expect(keys.length).toBeGreaterThanOrEqual(18);
    for (const k of keys) {
      expect((en as Record<string, string>)[k], k).toBeTruthy();
      expect(
        `${(fr as Record<string, string>)[k]} ${(en as Record<string, string>)[k]}`,
        k,
      ).not.toMatch(/admissible|eligible|on récupère|rembours[ée]|refunded/i);
    }
  });
});

describe("D. other screens and admin (style only)", () => {
  it("admin: sober (no mascot, confetti or background blobs), three columns, « Validate » violet, « Skip » white", () => {
    const a = read("src/components/v1/admin-corrections-v1.tsx");
    expect(a).toContain("lg:grid-cols-[16rem_minmax(0,1fr)_minmax(0,1fr)]");
    expect(a).toMatch(/<Button\s+type="button"\s+variant="outline"\s+data-testid="v1-admin-skip"/);
    expect(read("src/routes/admin.corrections.tsx")).toContain(
      '<AppShell title={t("v1.admin.title")} wide>',
    );
    expect(read("src/components/dealscan/app-shell.tsx")).toContain(
      'wide ? "min-h-screen" : "ds-blobs min-h-screen"',
    );
    expect(`${fr["v1.admin.skip"]}/${en["v1.admin.skip"]}`).toBe("Passer/Skip");
  });
  it("« Run the task now » keeps a reminder that it must be admin-only before launch", () => {
    expect(read("src/components/v1/price-v1.tsx")).toMatch(
      /AVANT LE LANCEMENT : réserver ce bouton à l'admin/,
    );
    expect(read("src/lib/v1/prices-v1.functions.ts")).toMatch(
      /AVANT LE LANCEMENT : réserver à l'admin/,
    );
  });
  it("no yellow text on white (contrast): warning colour is only used as a background", () => {
    for (const f of [
      "src/components/v1/receipts-v1.tsx",
      "src/components/v1/policies-v1.tsx",
      "src/components/v1/protect-v1.tsx",
      "src/components/v1/wallet-v1.tsx",
      "src/components/dealscan/home-sections.tsx",
    ])
      expect(read(f), f).not.toMatch(/(?<![-:])text-warning(?![-\w])/);
  });
});

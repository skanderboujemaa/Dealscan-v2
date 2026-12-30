// Phase 9 — refonte du design « Direction B » : uniquement l'apparence. Ces tests gardent les garde-fous visuels
// (aucune police distante, mouvement coupé, accessibilité de la mascotte).
// Phase 10 : le style « Direction B » (palette, jaune, Tiki dans les écrans, étoiles, onglets du Wallet) est
// remplacé par les maquettes du fondateur ; les tests de style correspondants sont dans v1-phase10.test.tsx.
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
  it("no remote font or CDN (system stack)", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).not.toMatch(/fonts\.googleapis|fonts\.gstatic|cdn\./);
    expect(css).not.toMatch(/@import\s+url\(|https?:\/\//);
    expect(css).toMatch(/--ds-font-text: ui-sans-serif, system-ui/);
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

describe("B. home, scanner, receipts (style only)", () => {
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
    expect(ui).not.toMatch(/<Tiki|Confetti|<DMark/);
  });
});

describe("C. Price Protect, congratulations, coupon, Wallet (style only)", () => {
  const ui = read("src/components/v1/protect-v1.tsx");
  it("choice: brand card, banner, « +bonus », amount, « Instant coupon », button texts", () => {
    expect(ui).toContain(
      'className="ds-brand-card relative p-3 pt-4" data-testid="v1-coupon-offer"',
    );
    expect(ui).toMatch(/<BrandBanner banner=\{display\.banner\} name=\{display\.name\} arch \/>/);
    expect(ui).toMatch(/data-testid="v1-bonus-star"[\s\S]*v1\.protect\.bonusOffered/);
    expect(fr["v1.protect.chooseCoupon"]).toBe("Choisir mes {amount} {brand}");
    expect(fr["v1.protect.mention"]).toBe(
      "Baisse possible, à confirmer en magasin. Valable dans les {days} jours suivant l'achat.",
    );
    expect(en["v1.protect.mention"]).toContain("to confirm in store");
  });
  it("congratulations right after the coupon choice: still the fictive code and the mention twice", () => {
    expect(ui).toMatch(/if \(party\)[\s\S]*data-mode="celebrate"/);
    expect(ui).toMatch(
      /if \(party\)[\s\S]*<FictiveNotice \/>[\s\S]*<Barcode value=\{reward\.code\}[\s\S]*<FictiveNotice \/>/,
    );
    expect(`${fr["v1.protect.bravo"]} ${en["v1.protect.bravo"]}`).toBe("Bravo ! Well done!");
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
  it("admin: sober (no mascot, no confetti), three columns, « Validate » violet, « Skip » white", () => {
    const a = read("src/components/v1/admin-corrections-v1.tsx");
    expect(a).toContain("lg:grid-cols-[16rem_minmax(0,1fr)_minmax(0,1fr)]");
    expect(a).toMatch(/<Button\s+type="button"\s+variant="outline"\s+data-testid="v1-admin-skip"/);
    expect(read("src/routes/admin.corrections.tsx")).toContain(
      '<AppShell title={t("v1.admin.title")} wide>',
    );
    expect(read("src/components/v1/admin-corrections-v1.tsx")).not.toMatch(/<Tiki|<DMark|Confetti/);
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

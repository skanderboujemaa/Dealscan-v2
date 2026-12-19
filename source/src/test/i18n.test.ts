import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE,
  MESSAGES,
  formatDateFor,
  formatMoneyFor,
  intlLocale,
  localeCookie,
  localeFromAcceptLanguage,
  localeFromCookieHeader,
  pageTitle,
  pluralKey,
  resolveLocale,
  translate,
  type MessageKey,
} from "@/lib/i18n";
import { checkReceiptFile } from "@/lib/receipt-file";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("i18n dictionaries", () => {
  it("has the same keys in French and English, none empty", () => {
    expect(Object.keys(MESSAGES.en).sort()).toEqual(Object.keys(MESSAGES.fr).sort());
    for (const locale of ["fr", "en"] as const) {
      for (const [key, value] of Object.entries(MESSAGES[locale]))
        expect(value.trim(), `${locale}:${key}`).not.toBe("");
    }
  });
  it("uses the same placeholders in both languages", () => {
    for (const key of Object.keys(MESSAGES.fr) as MessageKey[]) {
      expect(placeholders(MESSAGES.en[key]), key).toEqual(placeholders(MESSAGES.fr[key]));
    }
  });
  it("has a translation for every receipt file issue code", () => {
    for (const code of [
      "unsupported",
      "empty",
      "tooLarge",
      "notFound",
      "sizeMismatch",
      "hashMismatch",
      "invalid",
    ]) {
      expect(MESSAGES.fr).toHaveProperty(`file.${code}`);
    }
  });
  it("keeps the money rules visible in both languages", () => {
    expect(translate("fr", "wallet.potentialNotReceived")).toMatch(
      /n'est pas un remboursement reçu/,
    );
    expect(translate("en", "wallet.potentialNotReceived")).toMatch(/not a received refund/);
    expect(translate("en", "wallet.withdrawDisabled")).toMatch(/licensed payment provider/);
    expect(translate("en", "common.unknown")).toBe("Unknown");
    expect(translate("fr", "common.unknown")).toBe("Inconnu");
  });
});

describe("locale resolution", () => {
  it("defaults to French", () => {
    expect(DEFAULT_LOCALE).toBe("fr");
    expect(resolveLocale(undefined, undefined)).toBe("fr");
    expect(resolveLocale("", "de-DE,es;q=0.8")).toBe("fr");
  });
  it("follows the browser language when no choice was saved", () => {
    expect(resolveLocale(null, "en-CA,en;q=0.9,fr;q=0.8")).toBe("en");
    expect(resolveLocale(null, "fr-CA,fr;q=0.9,en;q=0.8")).toBe("fr");
    expect(resolveLocale(null, ["en-US", "fr-CA"])).toBe("en");
  });
  it("honours q-weights and ignores q=0", () => {
    expect(localeFromAcceptLanguage("de;q=1, en;q=0.4, fr;q=0.7")).toBe("fr");
    expect(localeFromAcceptLanguage("en;q=0, fr;q=0.1")).toBe("fr");
    expect(localeFromAcceptLanguage("en;q=0")).toBeNull();
  });
  it("gives priority to the saved choice", () => {
    expect(resolveLocale(`theme=dark; ${LOCALE_COOKIE}=en`, "fr-CA")).toBe("en");
    expect(resolveLocale(`${LOCALE_COOKIE}=fr`, "en-CA")).toBe("fr");
  });
  it("rejects unknown cookie values", () => {
    expect(localeFromCookieHeader(`${LOCALE_COOKIE}=es`)).toBeNull();
    expect(localeFromCookieHeader(`x${LOCALE_COOKIE}=en`)).toBeNull();
    expect(resolveLocale(`${LOCALE_COOKIE}=<script>`, "en")).toBe("en");
  });
  it("writes a one-year, site-wide, lax cookie", () => {
    expect(localeCookie("en")).toBe(`${LOCALE_COOKIE}=en; Path=/; Max-Age=31536000; SameSite=Lax`);
  });
});

describe("formatting", () => {
  it("translates with placeholders and keeps unknown ones visible", () => {
    expect(translate("en", "wallet.confirmedOn", { date: "May 2" })).toBe("Confirmed on May 2");
    expect(translate("fr", "wallet.confirmedOn")).toBe("Confirmé le {date}");
    expect(pageTitle("en", "scanner.metaTitle")).toBe("Scan a receipt — DealScan");
  });
  it("applies Canadian plural rules", () => {
    expect(pluralKey("fr", "nav.notificationsUnread", 0)).toBe("nav.notificationsUnread.one");
    expect(pluralKey("fr", "nav.notificationsUnread", 2)).toBe("nav.notificationsUnread.other");
    expect(pluralKey("en", "nav.notificationsUnread", 1)).toBe("nav.notificationsUnread.one");
    expect(pluralKey("en", "nav.notificationsUnread", 0)).toBe("nav.notificationsUnread.other");
  });
  it("formats CAD in fr-CA and en-CA", () => {
    expect(intlLocale("en")).toBe("en-CA");
    expect(formatMoneyFor("en", 1234)).toBe("$12.34");
    expect(formatMoneyFor("fr", 1234).replace(/\s/g, " ")).toBe("12,34 $");
    expect(formatDateFor("en", "2026-03-05T12:00:00Z")).toMatch(/March 5, 2026/);
    expect(formatDateFor("fr", "2026-03-05T12:00:00Z")).toMatch(/5 mars 2026/);
  });
});

describe("receipt file checks expose stable codes", () => {
  it("returns a code the UI can translate", () => {
    expect(checkReceiptFile("text/plain", 10)).toMatchObject({ ok: false, code: "unsupported" });
    expect(checkReceiptFile("image/png", 0)).toMatchObject({ ok: false, code: "empty" });
    expect(checkReceiptFile("application/pdf", 16 * 1024 * 1024)).toMatchObject({
      ok: false,
      code: "tooLarge",
    });
    expect(checkReceiptFile("application/pdf", 1000)).toEqual({ ok: true });
  });
});

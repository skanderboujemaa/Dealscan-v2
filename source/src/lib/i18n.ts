import { fr, type MessageKey } from "@/locales/fr";
import { en } from "@/locales/en";

export type { MessageKey };
/**
 * DealScan UI translations (Canada: fr-CA / en-CA, CAD).
 * Pure module: no React, no DOM, no server API, so it is safe on both sides and easy to test.
 * Every English key must exist in French and vice versa (enforced by the type of `en`).
 * Server decisions, amounts and statuses are never translated here: only their display labels.
 */

export const LOCALES = ["fr", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "fr";
export const LOCALE_COOKIE = "dealscan_locale";
/** One year. */
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export const LOCALE_NAMES: Record<Locale, string> = { fr: "Français", en: "English" };

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** BCP 47 tag used for Intl formatting (always Canadian). */
export function intlLocale(locale: Locale): "fr-CA" | "en-CA" {
  return locale === "en" ? "en-CA" : "fr-CA";
}

/** Reads the locale cookie from a raw Cookie header / document.cookie string. */
export function localeFromCookieHeader(cookieHeader: string | null | undefined): Locale | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === LOCALE_COOKIE) {
      const value = decodeURIComponent(rest.join("="));
      return isLocale(value) ? value : null;
    }
  }
  return null;
}

/**
 * Picks the first supported language of an Accept-Language header (or navigator.languages),
 * honouring q-weights. Unsupported or missing ⇒ null.
 */
export function localeFromAcceptLanguage(
  header: string | readonly string[] | null | undefined,
): Locale | null {
  if (!header) return null;
  const entries = (typeof header === "string" ? header.split(",") : [...header])
    .map((raw, index) => {
      const [tag = "", ...params] = raw.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q ? Number(q.slice(2)) : 1;
      return {
        lang: tag.toLowerCase().split("-")[0] ?? "",
        weight: Number.isFinite(weight) ? weight : 0,
        index,
      };
    })
    .filter((e) => e.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  for (const e of entries) if (isLocale(e.lang)) return e.lang;
  return null;
}

/** Explicit choice (cookie) wins, then the browser language, then French. */
export function resolveLocale(
  cookieHeader: string | null | undefined,
  acceptLanguage: string | readonly string[] | null | undefined,
): Locale {
  return (
    localeFromCookieHeader(cookieHeader) ??
    localeFromAcceptLanguage(acceptLanguage) ??
    DEFAULT_LOCALE
  );
}

export function localeCookie(locale: Locale): string {
  return `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax`;
}


export const MESSAGES: Record<Locale, Record<MessageKey, string>> = { fr, en };

export type MessageVars = Record<string, string | number>;

/** Looks up a message and fills `{name}` placeholders. Missing variables are left visible. */
export function translate(locale: Locale, key: MessageKey, vars?: MessageVars): string {
  const template = MESSAGES[locale][key] ?? MESSAGES[DEFAULT_LOCALE][key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

/** Chooses `<key>.one` / `<key>.other` with Canadian plural rules (French: 0 and 1 are singular). */
export function pluralKey<K extends string>(
  locale: Locale,
  base: K,
  n: number,
): `${K}.one` | `${K}.other` {
  const rule = new Intl.PluralRules(intlLocale(locale)).select(n);
  return rule === "one" ? `${base}.one` : `${base}.other`;
}

export function formatMoneyFor(locale: Locale, cents: number, currency = "CAD"): string {
  return new Intl.NumberFormat(intlLocale(locale), { style: "currency", currency }).format(
    cents / 100,
  );
}

export function formatDateFor(
  locale: Locale,
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" },
): string {
  return new Date(value).toLocaleDateString(intlLocale(locale), options);
}

export function formatDateTimeFor(
  locale: Locale,
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  },
): string {
  return new Date(value).toLocaleString(intlLocale(locale), options);
}

/** A calendar date (YYYY-MM-DD) read at noon so no time zone can move it to the previous day. */
export function formatDayFor(
  locale: Locale,
  day: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatDateFor(locale, `${day}T12:00:00`, options);
}

export function hasMessage(key: string): key is MessageKey {
  return Object.hasOwn(MESSAGES[DEFAULT_LOCALE], key);
}

/**
 * Label of a server code (status, reason, kind…) under `prefix.` — an unknown code is shown as is,
 * never replaced by a guessed label.
 */
export function translateCode(locale: Locale, prefix: string, code: string): string {
  const key = `${prefix}.${code}`;
  return hasMessage(key) ? translate(locale, key) : code;
}

/** Page title shared by every route head. */
export function pageTitle(locale: Locale, key: MessageKey): string {
  return `${translate(locale, key)} — ${translate(locale, "app.titleSuffix")}`;
}

/** Keys present in `a` but not in `b`: used to prove both dictionaries stay in step. */
export function missingKeys(a: Record<string, string>, b: Record<string, string>): string[] {
  return Object.keys(a).filter((k) => !Object.prototype.hasOwnProperty.call(b, k)).sort();
}

import { createContext, useCallback, useContext, useMemo } from "react";
import { useRouter } from "@tanstack/react-router";
import {
  DEFAULT_LOCALE,
  formatDateFor,
  formatDateTimeFor,
  formatDayFor,
  formatMoneyFor,
  localeCookie,
  pluralKey,
  translate,
  translateCode,
  type Locale,
  type MessageKey,
  type MessageVars,
} from "@/lib/i18n";

/**
 * Language of the current render, provided by the root shell from the root route context.
 * Outside the app shell (isolated component tests) it falls back to French.
 */
export const LocaleContext = createContext<Locale>(DEFAULT_LOCALE);

/** Current UI language and translation helpers. */
export function useLocale() {
  const locale = useContext(LocaleContext);
  // May be absent when a component is rendered on its own; switching language then only sets the cookie.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | null;
  const setLocale = useCallback(
    (next: Locale) => {
      document.cookie = localeCookie(next);
      document.documentElement.lang = next;
      void router?.invalidate();
    },
    [router],
  );
  return useMemo(
    () => ({
      locale,
      setLocale,
      t: (key: MessageKey, vars?: MessageVars) => translate(locale, key, vars),
      /** `base` must have `.one` and `.other` variants; `{n}` is filled with the count. */
      tn: (base: string, n: number, vars?: MessageVars) =>
        translate(locale, pluralKey(locale, base, n) as MessageKey, { n, ...vars }),
      money: (cents: number, currency = "CAD") => formatMoneyFor(locale, cents, currency),
      dateTime: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) =>
        formatDateTimeFor(locale, value, options),
      day: (value: string, options?: Intl.DateTimeFormatOptions) =>
        formatDayFor(locale, value, options),
      /** Label of a server code; unknown codes are shown unchanged. */
      code: (prefix: string, value: string) => translateCode(locale, prefix, value),
      date: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) =>
        formatDateFor(locale, value, options),
    }),
    [locale, setLocale],
  );
}

import { useCallback, useMemo } from "react";
import { useRouteContext, useRouter } from "@tanstack/react-router";
import {
  DEFAULT_LOCALE,
  formatDateFor,
  formatMoneyFor,
  localeCookie,
  pluralKey,
  translate,
  type Locale,
  type MessageKey,
  type MessageVars,
} from "@/lib/i18n";

/** Current UI language (from the root route context) and translation helpers. */
export function useLocale() {
  const locale = useRouteContext({ from: "__root__", select: (c) => c.locale }) ?? DEFAULT_LOCALE;
  const router = useRouter();
  const setLocale = useCallback(
    (next: Locale) => {
      document.cookie = localeCookie(next);
      document.documentElement.lang = next;
      void router.invalidate();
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
      date: (value: string | number | Date, options?: Intl.DateTimeFormatOptions) =>
        formatDateFor(locale, value, options),
    }),
    [locale, setLocale],
  );
}

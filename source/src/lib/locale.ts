import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { resolveLocale, type Locale } from "./i18n";

/**
 * Locale of the current render. Server: Cookie then Accept-Language headers, so the first HTML
 * is already in the right language (no flash). Client: same cookie, then navigator.languages.
 */
export const getInitialLocale = createIsomorphicFn()
  .server((): Locale =>
    resolveLocale(getRequestHeader("cookie"), getRequestHeader("accept-language")),
  )
  .client((): Locale => resolveLocale(document.cookie, navigator.languages));

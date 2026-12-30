import type { Locale } from "./i18n";

/**
 * Languages without a set of pictures of their own yet, and the language whose
 * pictures their pages show meanwhile. Once public/illustrations/<locale> has
 * a set, remove its line here; with no line left, remove this file.
 */
const BORROWED: Partial<Record<Locale, Locale>> = {
  tr: "en",
};

/** The language of public/illustrations whose pictures a page shows. */
export function illustrationLocale(locale: Locale): Locale {
  return BORROWED[locale] ?? locale;
}

/**
 * User-facing copy: the metadata field labels, passed as whole bundles so the
 * host resolves them against the live app language (exact tag, then base
 * language, then the English default). "Open Library" is a name and stays as is.
 */

type Localized = { default: string; [locale: string]: string };

const STRINGS = {
  rating: {
    default: "Open Library rating",
    "zh-Hans": "Open Library 评分",
    "zh-Hant": "Open Library 評分",
    ja: "Open Library の評価",
    de: "Open-Library-Bewertung",
    fr: "Note Open Library",
    es: "Valoración en Open Library",
    ru: "Оценка Open Library",
    ko: "Open Library 평점",
    "pt-BR": "Avaliação na Open Library",
    it: "Valutazione su Open Library",
  },
  ratingCount: {
    default: "Open Library ratings",
    "zh-Hans": "Open Library 评分人数",
    "zh-Hant": "Open Library 評分人數",
    ja: "Open Library の評価数",
    de: "Open-Library-Bewertungen",
    fr: "Nombre de notes Open Library",
    es: "Valoraciones en Open Library",
    ru: "Число оценок Open Library",
    ko: "Open Library 평가 수",
    "pt-BR": "Número de avaliações na Open Library",
    it: "Numero di valutazioni su Open Library",
  },
  pages: {
    default: "Pages",
    "zh-Hans": "页数",
    "zh-Hant": "頁數",
    ja: "ページ数",
    de: "Seiten",
    fr: "Pages",
    es: "Páginas",
    ru: "Страниц",
    ko: "쪽수",
    "pt-BR": "Páginas",
    it: "Pagine",
  },
  firstPublished: {
    default: "First published",
    "zh-Hans": "首次出版",
    "zh-Hant": "首次出版",
    ja: "初版",
    de: "Erstausgabe",
    fr: "Première publication",
    es: "Primera publicación",
    ru: "Первое издание",
    ko: "초판 출간",
    "pt-BR": "Primeira publicação",
    it: "Prima pubblicazione",
  },
  url: {
    default: "Open Library page",
    "zh-Hans": "Open Library 页面",
    "zh-Hant": "Open Library 頁面",
    ja: "Open Library のページ",
    de: "Open-Library-Seite",
    fr: "Page Open Library",
    es: "Página de Open Library",
    ru: "Страница Open Library",
    ko: "Open Library 페이지",
    "pt-BR": "Página na Open Library",
    it: "Pagina su Open Library",
  },
} satisfies Record<string, Localized>;

export type StringKey = keyof typeof STRINGS;

/** The app's translation tags; every key carries all of them. */
export const TRANSLATED_LOCALES = ["zh-Hans", "zh-Hant", "ja", "ru", "fr", "de", "es", "ko", "pt-BR", "it"] as const;

/** Exposed for the completeness test. */
export const STRING_TABLE: Readonly<Record<StringKey, Localized>> = STRINGS;

/** The whole bundle, for registration labels the host resolves against the live locale. */
export function localized(key: StringKey): { default: string; translations: Record<string, string> } {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

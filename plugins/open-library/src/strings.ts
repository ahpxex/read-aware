/**
 * User-facing copy: the metadata field labels, passed as whole bundles so the
 * host resolves them against the live app language (exact tag, then base
 * language, then the English default). "Open Library" is a name and stays as is.
 */

type Localized = { default: string; [locale: string]: string };

const STRINGS = {
  rating: {
    default: "Rating",
    "zh-Hans": "评分",
    "zh-Hant": "評分",
    ja: "評価",
    ru: "Оценка",
    fr: "Note",
    de: "Bewertung",
    es: "Valoración",
    ko: "평점",
    "pt-BR": "Avaliação",
    it: "Valutazione",
    tr: "Puan",
  },
  ratingCount: {
    default: "Number of ratings",
    "zh-Hans": "评分人数",
    "zh-Hant": "評分人數",
    ja: "評価数",
    ru: "Число оценок",
    fr: "Nombre de notes",
    de: "Anzahl der Bewertungen",
    es: "Número de valoraciones",
    ko: "평가 수",
    "pt-BR": "Número de avaliações",
    it: "Numero di valutazioni",
    tr: "Puan sayısı",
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
    tr: "Sayfa sayısı",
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
    tr: "İlk yayın",
  },
  url: {
    default: "Web page",
    "zh-Hans": "网页",
    "zh-Hant": "網頁",
    ja: "ウェブページ",
    ru: "Веб-страница",
    fr: "Page web",
    de: "Webseite",
    es: "Página web",
    ko: "웹페이지",
    "pt-BR": "Página na web",
    it: "Pagina web",
    tr: "Web sayfası",
  },
} satisfies Record<string, Localized>;

export type StringKey = keyof typeof STRINGS;

/** The app's translation tags; every key carries all of them. */
export const TRANSLATED_LOCALES = [
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ru",
  "fr",
  "de",
  "es",
  "ko",
  "pt-BR",
  "it",
  "tr",
] as const;

/** Exposed for the completeness test. */
export const STRING_TABLE: Readonly<Record<StringKey, Localized>> = STRINGS;

/** The whole bundle, for registration labels the host resolves against the live locale. */
export function localized(key: StringKey): { default: string; translations: Record<string, string> } {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

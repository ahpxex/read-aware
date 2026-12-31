/**
 * User-facing copy. Labels registered once are passed as whole bundles
 * ({@link localized}), so the host resolves them against the live app language
 * (exact tag, then base language, then the English default); what a view says
 * is resolved the same way as it is shown ({@link tr}). "Open Library" is a name and stays as is.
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
  lookUpBooks: {
    default: "Look up in Open Library",
    "zh-Hans": "在 Open Library 中查找",
    "zh-Hant": "在 Open Library 中查找",
    ja: "Open Library で調べる",
    ru: "Найти в Open Library",
    fr: "Rechercher dans Open Library",
    de: "In Open Library nachschlagen",
    es: "Buscar en Open Library",
    ko: "Open Library에서 찾기",
    "pt-BR": "Buscar na Open Library",
    it: "Cerca in Open Library",
    tr: "Open Library’de ara",
  },
  foundOf: {
    default: "Details found: {found} of {total}",
    "zh-Hans": "找到信息：{found} / {total} 本",
    "zh-Hant": "找到資訊：{found} / {total} 本",
    ja: "情報が見つかった本：{found} / {total}",
    ru: "Сведения найдены: {found} из {total}",
    fr: "Informations trouvées : {found} sur {total}",
    de: "Angaben gefunden: {found} von {total}",
    es: "Datos encontrados: {found} de {total}",
    ko: "정보를 찾은 책: {found} / {total}",
    "pt-BR": "Informações encontradas: {found} de {total}",
    it: "Informazioni trovate: {found} su {total}",
    tr: "Bilgisi bulunan: {found} / {total}",
  },
  notFound: {
    default: "Not in Open Library",
    "zh-Hans": "Open Library 中没有",
    "zh-Hant": "Open Library 中沒有",
    ja: "Open Library にない本",
    ru: "Нет в Open Library",
    fr: "Absents d’Open Library",
    de: "Nicht in Open Library",
    es: "No están en Open Library",
    ko: "Open Library에 없는 책",
    "pt-BR": "Não estão na Open Library",
    it: "Non presenti in Open Library",
    tr: "Open Library’de olmayanlar",
  },
  notAsked: {
    default: "Not looked up yet",
    "zh-Hans": "还没有查找",
    "zh-Hant": "還沒有查找",
    ja: "まだ調べていない本",
    ru: "Ещё не искали",
    fr: "Pas encore recherchés",
    de: "Noch nicht nachgeschlagen",
    es: "Aún sin buscar",
    ko: "아직 찾지 않은 책",
    "pt-BR": "Ainda não buscados",
    it: "Non ancora cercati",
    tr: "Henüz aranmayanlar",
  },
  goOn: {
    default: "Look up the rest",
    "zh-Hans": "查找其余的书",
    "zh-Hant": "查找其餘的書",
    ja: "残りを調べる",
    ru: "Искать остальные",
    fr: "Rechercher les autres",
    de: "Übrige nachschlagen",
    es: "Buscar los demás",
    ko: "나머지 찾기",
    "pt-BR": "Buscar os restantes",
    it: "Cerca gli altri",
    tr: "Kalanları ara",
  },
  stop: {
    default: "Stop",
    "zh-Hans": "停止",
    "zh-Hant": "停止",
    ja: "停止",
    ru: "Остановить",
    fr: "Arrêter",
    de: "Stoppen",
    es: "Detener",
    ko: "중지",
    "pt-BR": "Parar",
    it: "Interrompi",
    tr: "Durdur",
  },
  more: {
    default: "And more: {count}",
    "zh-Hans": "还有 {count} 本",
    "zh-Hant": "還有 {count} 本",
    ja: "ほか {count} 冊",
    ru: "И ещё: {count}",
    fr: "Et d’autres : {count}",
    de: "Und weitere: {count}",
    es: "Y más: {count}",
    ko: "그 밖에 {count}권",
    "pt-BR": "E mais: {count}",
    it: "E altri: {count}",
    tr: "Ve diğerleri: {count}",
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

/** The string in `locale`, with its {placeholders} filled in. */
export function tr(locale: string, key: StringKey, values: Record<string, string | number> = {}): string {
  const bundle: Localized = STRINGS[key];
  const text = bundle[locale] ?? bundle[locale.split("-")[0]!] ?? bundle.default;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
}

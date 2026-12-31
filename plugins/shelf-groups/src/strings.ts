/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`) each time
 * it is shown: exact tag, then base language, then the English default. Titles
 * registered once go through {@link localized}, so the host keeps resolving
 * them after a language switch.
 */
import type { PluginLocalizedText } from "@read-aware/plugin-types";

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  tags: {
    default: "Tags",
    "zh-Hans": "标签",
    "zh-Hant": "標籤",
    ja: "タグ",
    ru: "Теги",
    fr: "Étiquettes",
    de: "Schlagwörter",
    es: "Etiquetas",
    ko: "태그",
    "pt-BR": "Etiquetas",
    it: "Tag",
    tr: "Etiketler",
  },
  series: {
    default: "Series",
    "zh-Hans": "丛书",
    "zh-Hant": "叢書",
    ja: "シリーズ",
    ru: "Серия",
    fr: "Série",
    de: "Reihe",
    es: "Serie",
    ko: "시리즈",
    "pt-BR": "Série",
    it: "Serie",
    tr: "Dizi",
  },
  language: {
    default: "Language",
    "zh-Hans": "语言",
    "zh-Hant": "語言",
    ja: "言語",
    ru: "Язык",
    fr: "Langue",
    de: "Sprache",
    es: "Idioma",
    ko: "언어",
    "pt-BR": "Idioma",
    it: "Lingua",
    tr: "Dil",
  },
  publisher: {
    default: "Publisher",
    "zh-Hans": "出版社",
    "zh-Hant": "出版社",
    ja: "出版社",
    ru: "Издательство",
    fr: "Éditeur",
    de: "Verlag",
    es: "Editorial",
    ko: "출판사",
    "pt-BR": "Editora",
    it: "Editore",
    tr: "Yayınevi",
  },
  decade: {
    default: "Decade",
    "zh-Hans": "出版年代",
    "zh-Hant": "出版年代",
    ja: "出版年代",
    ru: "Десятилетие",
    fr: "Décennie",
    de: "Jahrzehnt",
    es: "Década",
    ko: "출간 연대",
    "pt-BR": "Década",
    it: "Decennio",
    tr: "On yıl",
  },
  decadeName: {
    default: "{year}s",
    "zh-Hans": "{year} 年代",
    "zh-Hant": "{year} 年代",
    ja: "{year}年代",
    ru: "{year}-е",
    fr: "Années {year}",
    de: "{year}er",
    es: "Década de {year}",
    ko: "{year}년대",
    "pt-BR": "Década de {year}",
    it: "Anni {year}",
    tr: "{year}’{suffix}",
  },
} satisfies Record<string, Localized>;

type StringKey = keyof typeof STRINGS;

export function tr(locale: string, key: StringKey, params: Record<string, string> = {}): string {
  const bundle: Localized = STRINGS[key];
  const tag = locale.toLowerCase();
  const base = tag.split("-")[0]!;
  const match =
    Object.keys(bundle).find((candidate) => candidate.toLowerCase() === tag) ??
    Object.keys(bundle).find((candidate) => candidate !== "default" && candidate.toLowerCase() === base);
  let text = bundle[match ?? "default"] ?? bundle.default;
  for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(value);
  return text;
}

/** The whole bundle, for contribution titles the host resolves against the live locale. */
export function localized(key: StringKey): PluginLocalizedText {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

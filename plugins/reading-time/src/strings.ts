/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`) each time
 * it is shown: exact tag, then base language, then the English default. Titles
 * registered once go through {@link localized}, so the host keeps resolving
 * them after a language switch.
 */
import type { PluginLocalizedText } from "@read-aware/plugin-types";

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  chapterTitle: {
    default: "Time left in chapter",
    "zh-Hans": "本章剩余时间",
    "zh-Hant": "本章剩餘時間",
    ja: "章の残り時間",
    ru: "До конца главы",
    fr: "Temps restant du chapitre",
    de: "Restzeit im Kapitel",
    es: "Tiempo restante del capítulo",
    ko: "이 장의 남은 시간",
    "pt-BR": "Tempo restante do capítulo",
    it: "Tempo rimanente del capitolo",
    tr: "Bölümde kalan süre",
  },
  bookTitle: {
    default: "Time left in book",
    "zh-Hans": "全书剩余时间",
    "zh-Hant": "全書剩餘時間",
    ja: "本の残り時間",
    ru: "До конца книги",
    fr: "Temps restant du livre",
    de: "Restzeit im Buch",
    es: "Tiempo restante del libro",
    ko: "책의 남은 시간",
    "pt-BR": "Tempo restante do livro",
    it: "Tempo rimanente del libro",
    tr: "Kitapta kalan süre",
  },
  contentsTitle: {
    default: "Chapter times",
    "zh-Hans": "每章时长",
    "zh-Hant": "每章時長",
    ja: "各章の時間",
    ru: "Время глав",
    fr: "Durée des chapitres",
    de: "Kapitelzeiten",
    es: "Duración de los capítulos",
    ko: "장별 시간",
    "pt-BR": "Duração dos capítulos",
    it: "Durata dei capitoli",
    tr: "Bölüm süreleri",
  },
  chapterLeft: {
    default: "{time} left in chapter",
    "zh-Hans": "本章还剩{time}",
    "zh-Hant": "本章還剩{time}",
    ja: "この章はあと{time}",
    ru: "До конца главы {time}",
    fr: "{time} avant la fin du chapitre",
    de: "Noch {time} im Kapitel",
    es: "{time} para acabar el capítulo",
    ko: "이 장은 {time} 남음",
    "pt-BR": "{time} para o fim do capítulo",
    it: "{time} alla fine del capitolo",
    tr: "Bölümün bitmesine {time}",
  },
  bookLeft: {
    default: "{time} left in book",
    "zh-Hans": "全书还剩{time}",
    "zh-Hant": "全書還剩{time}",
    ja: "この本はあと{time}",
    ru: "До конца книги {time}",
    fr: "{time} avant la fin du livre",
    de: "Noch {time} im Buch",
    es: "{time} para acabar el libro",
    ko: "이 책은 {time} 남음",
    "pt-BR": "{time} para o fim do livro",
    it: "{time} alla fine del libro",
    tr: "Kitabın bitmesine {time}",
  },
  left: {
    default: "{time} left",
    "zh-Hans": "还剩{time}",
    "zh-Hant": "還剩{time}",
    ja: "あと{time}",
    ru: "Осталось {time}",
    fr: "Encore {time}",
    de: "Noch {time}",
    es: "Quedan {time}",
    ko: "{time} 남음",
    "pt-BR": "Faltam {time}",
    it: "Ancora {time}",
    tr: "{time} kaldı",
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

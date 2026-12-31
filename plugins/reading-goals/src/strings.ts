/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`) each time
 * it is shown: exact tag, then base language, then the English default. Titles
 * registered once go through {@link localized}, so the host keeps resolving
 * them after a language switch.
 */
import type { PluginLocalizedText } from "@read-aware/plugin-types";

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  title: {
    default: "Today’s goal",
    "zh-Hans": "今日目标",
    "zh-Hant": "今日目標",
    ja: "今日の目標",
    ru: "Цель на сегодня",
    fr: "Objectif du jour",
    de: "Tagesziel",
    es: "Objetivo de hoy",
    ko: "오늘의 목표",
    "pt-BR": "Meta de hoje",
    it: "Obiettivo di oggi",
    tr: "Bugünün hedefi",
  },
  done: {
    default: "{minutes} of {goal}",
    "zh-Hans": "{minutes} / {goal}",
    "zh-Hant": "{minutes} / {goal}",
    ja: "{minutes} / {goal}",
    ru: "{minutes} из {goal}",
    fr: "{minutes} sur {goal}",
    de: "{minutes} von {goal}",
    es: "{minutes} de {goal}",
    ko: "{minutes} / {goal}",
    "pt-BR": "{minutes} de {goal}",
    it: "{minutes} su {goal}",
    tr: "{minutes} / {goal}",
  },
  left: {
    default: "{time} to go",
    "zh-Hans": "还差{time}",
    "zh-Hant": "還差{time}",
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
  met: {
    default: "Goal met for today",
    "zh-Hans": "今天读够了",
    "zh-Hant": "今天讀夠了",
    ja: "今日の目標を達成",
    ru: "Цель на сегодня выполнена",
    fr: "Objectif du jour atteint",
    de: "Tagesziel erreicht",
    es: "Objetivo de hoy cumplido",
    ko: "오늘 목표를 채웠어요",
    "pt-BR": "Meta de hoje cumprida",
    it: "Obiettivo di oggi raggiunto",
    tr: "Bugünün hedefi tamam",
  },
} satisfies Record<string, Localized>;

/** "6 days in a row", by the plural forms each language has. */
const STREAK: Record<string, Partial<Record<Intl.LDMLPluralRule, string>> & { other: string }> = {
  default: { one: "{count} day in a row", other: "{count} days in a row" },
  "zh-Hans": { other: "连续 {count} 天" },
  "zh-Hant": { other: "連續 {count} 天" },
  ja: { other: "{count}日連続" },
  ru: {
    one: "{count} день подряд",
    few: "{count} дня подряд",
    many: "{count} дней подряд",
    other: "{count} дня подряд",
  },
  fr: { one: "{count} jour d’affilée", other: "{count} jours d’affilée" },
  de: { one: "{count} Tag in Folge", other: "{count} Tage in Folge" },
  es: { one: "{count} día seguido", other: "{count} días seguidos" },
  ko: { other: "{count}일 연속" },
  "pt-BR": { one: "{count} dia seguido", other: "{count} dias seguidos" },
  it: { one: "{count} giorno di fila", other: "{count} giorni di fila" },
  tr: { other: "{count} gün üst üste" },
};

type StringKey = keyof typeof STRINGS;

/** The bundle's entry for a locale: its exact tag, its base language, or the default. */
function inLocale<T>(bundle: Record<string, T>, locale: string): T {
  const tag = locale.toLowerCase();
  const base = tag.split("-")[0]!;
  const match =
    Object.keys(bundle).find((candidate) => candidate.toLowerCase() === tag) ??
    Object.keys(bundle).find((candidate) => candidate !== "default" && candidate.toLowerCase() === base);
  return bundle[match ?? "default"]!;
}

function fill(text: string, params: Record<string, string>): string {
  for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(value);
  return text;
}

export const tr = (locale: string, key: StringKey, params: Record<string, string> = {}): string =>
  fill(inLocale<string>(STRINGS[key], locale), params);

/** The whole bundle, for contribution titles the host resolves against the live locale. */
export function localized(key: StringKey): PluginLocalizedText {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

/** `30 min`, as short as the language has it. */
export function minutesText(minutes: number, locale: string): string {
  const text = new Intl.NumberFormat(locale, { style: "unit", unit: "minute", unitDisplay: "short" }).format(minutes);
  // Turkish abbreviates with a full stop of its own, which reads as the end of a sentence.
  return locale.startsWith("tr") ? text.replace(/\.$/, "") : text;
}

export function streakText(days: number, locale: string): string {
  const forms = inLocale(STREAK, locale);
  return fill(forms[new Intl.PluralRules(locale).select(days)] ?? forms.other, {
    count: new Intl.NumberFormat(locale).format(days),
  });
}

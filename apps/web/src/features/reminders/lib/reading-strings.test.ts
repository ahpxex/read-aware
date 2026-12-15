import { afterAll, expect, test } from "bun:test";
import { initI18n, LOCALES } from "../../../i18n";
import { i18n } from "../../../i18n/instance";
import { numberFormatter } from "../../../i18n/format";
import { hoursMinutesTemplate, percentTemplate, readingStrings, unitTemplate } from "./reading-strings";

afterAll(async () => {
  await i18n.changeLanguage("en");
});

const fill = (template: string, n: number) => template.replace("{n}", String(n));

test("number templates read right for every number in every language", () => {
  for (const locale of LOCALES) {
    for (const unit of ["minute", "hour"] as const) {
      const template = unitTemplate(locale, unit);
      expect(template).toContain("{n}");
      const format = numberFormatter(locale, { style: "unit", unit, unitDisplay: "short" });
      // The shell fills any number into one template: the form must not
      // change with it (Russian's long forms would: минута / минуты / минут).
      for (const n of [1, 2, 3, 5, 11, 21, 22, 25, 59]) expect(fill(template, n)).toBe(format.format(n));
    }
    const percent = percentTemplate(locale);
    const format = numberFormatter(locale, { style: "percent", maximumFractionDigits: 0 });
    for (const n of [1, 5, 42, 99]) expect(fill(percent, n)).toBe(format.format(n / 100));
  }
});

test("hours and minutes join as each language joins units", () => {
  for (const locale of LOCALES) {
    const template = hoursMinutesTemplate(locale);
    expect(template.split("{hours}"), locale).toHaveLength(2);
    expect(template.split("{minutes}"), locale).toHaveLength(2);
    expect(template.indexOf("{hours}"), locale).toBeLessThan(template.indexOf("{minutes}"));
    // The joiner is the ICU build's: German is "{hours} {minutes}" in Apple's
    // ICU and "{hours}, {minutes}" in the one Bun bundles on Linux. Either
    // way it is only spacing and punctuation, never words of its own.
    expect(template.replace("{hours}", "").replace("{minutes}", ""), locale).toMatch(/^[\s\p{P}]*$/u);
  }
  expect(hoursMinutesTemplate("ja")).toBe("{hours}{minutes}");
  expect(hoursMinutesTemplate("ru")).toBe("{hours} {minutes}");
});

test("every language hands the shell whole copy with its placeholders", async () => {
  await initI18n("en");
  for (const locale of LOCALES) {
    await i18n.changeLanguage(locale);
    const strings = readingStrings(i18n.getFixedT(locale, "settings"), locale);
    for (const [key, value] of Object.entries(strings)) {
      if (key === "sentenceSeparator") continue;
      if (Array.isArray(value)) {
        expect(value).toHaveLength(7);
        for (const sentence of value) expect(sentence, `${locale} ${key}`).not.toMatch(/reminders\.|\{\{/u);
        continue;
      }
      // A missing translation would come back as its key.
      expect(value, `${locale} ${key}`).not.toMatch(/reminders\.|\{\{/u);
      expect(value.trim(), `${locale} ${key}`).not.toBe("");
    }
    for (const key of ["progressFinished", "progressStarted", "progressAt", "dailyAlso", "dailyAlsoMore"] as const)
      expect(strings[key], `${locale} ${key}`).toContain("{book}");
    for (const key of ["weeklyTop", "idleTitle"] as const) expect(strings[key], `${locale} ${key}`).toContain("{book}");
    expect(strings.progressAt).toContain("{percent}");
    expect(strings.dailyTitle).toContain("{duration}");
    expect(strings.weeklyTitle).toContain("{duration}");
    // Each day count is its own sentence; the seventh says "every day".
    expect(new Set(strings.weeklyDays).size).toBe(7);
    expect(strings.weeklyDays[2]).toContain("3");
    expect(strings.weeklyDays[6]).not.toContain("7");
  }
  await i18n.changeLanguage("zh-Hans");
  const chinese = readingStrings(i18n.getFixedT("zh-Hans", "settings"), "zh-Hans");
  expect(chinese.sentenceSeparator).toBe("");
  expect(chinese.minutes).toBe("{n}分钟");
  expect(chinese.progressAt).toBe("《{book}》读到了 {percent}。");
  expect(chinese.hoursMinutes).toBe("{hours}{minutes}");
  const english = readingStrings(i18n.getFixedT("en", "settings"), "en");
  expect(english.sentenceSeparator).toBe(" ");
  expect(english.minutes).toBe("{n} min");
  expect(english.hours).toBe("{n} hr");
  expect(english.hoursMinutes).toBe("{hours} {minutes}");
  expect(english.weeklyDays[0]).toBe("You read on 1 day this week.");
});

import { expect, test } from "bun:test";
import {
  dateFormatter,
  formatBytes,
  formatDate,
  formatDateRange,
  formatDuration,
  formatRelativeTime,
  numberFormatter,
} from "./format";
import { initI18n } from ".";
import { i18n } from "./instance";

test("formatters are built once per locale and options, then reused", () => {
  const options: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" };
  expect(dateFormatter("en", options)).toBe(dateFormatter("en", { ...options }));
  expect(dateFormatter("en", options)).not.toBe(dateFormatter("de", options));
  expect(dateFormatter("en", options)).not.toBe(dateFormatter("en", { month: "long" }));
  expect(numberFormatter("en", { style: "percent" })).toBe(numberFormatter("en", { style: "percent" }));
  expect(numberFormatter("en")).toBe(numberFormatter("en", undefined));
});

test("a language switch formats in the new language", async () => {
  const day = Date.UTC(2026, 10, 16, 12);
  await initI18n("en");
  // Other suites in the same run may have left another language active.
  await i18n.changeLanguage("en");
  const english = formatDate(day, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  expect(english).toBe("November 16, 2026");
  expect(formatDuration(3 * 3_600_000 + 20 * 60_000)).toBe("3h 20m");
  await i18n.changeLanguage("de");
  expect(formatDate(day, { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })).toBe(
    "16. November 2026",
  );
  await i18n.changeLanguage("tr");
  // Which no-break space stands before a unit depends on the system's ICU.
  const spoken = (ms: number) => formatDuration(ms).replace(/[\u00a0\u202f]/g, " ");
  expect(spoken(3 * 3_600_000 + 20 * 60_000)).toBe("3 sa 20 dk");
  expect(spoken(1)).toBe("<1 dk");
  await i18n.changeLanguage("en");
});

test("relative times read in the largest unit that fits, in the app language", async () => {
  const now = Date.UTC(2026, 11, 20, 12);
  await initI18n("en");
  await i18n.changeLanguage("en");
  expect(formatRelativeTime(now - 20_000, now)).toBe("now");
  expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5 minutes ago");
  expect(formatRelativeTime(now - 3 * 3_600_000, now)).toBe("3 hours ago");
  expect(formatRelativeTime(now - 24 * 3_600_000, now)).toBe("yesterday");
  expect(formatRelativeTime(now - 15 * 24 * 3_600_000, now)).toBe("2 weeks ago");
  expect(formatRelativeTime(now - 400 * 24 * 3_600_000, now)).toBe("last year");
  await i18n.changeLanguage("zh-Hans");
  expect(formatRelativeTime(now - 5 * 60_000, now)).toBe("5分钟前");
  await i18n.changeLanguage("en");
});

test("sizes read with one decimal at most, in the language's own units", async () => {
  await initI18n("en");
  await i18n.changeLanguage("en");
  const MB = 1024 * 1024;
  expect(formatBytes(512)).toBe("512B");
  expect(formatBytes(12_345_678)).toBe("11.8 MB");
  expect(formatBytes(50 * MB)).toBe("50 MB");
  expect(formatBytes(1024 * MB)).toBe("1 GB");
  expect(formatBytes(412.4 * MB)).toBe("412 MB");
  await i18n.changeLanguage("fr");
  expect(formatBytes(10 * 1024 * MB)).toMatch(/^10\sGo$/u); // a narrow no-break space
  await i18n.changeLanguage("en");
});

test("a range of days is written in dates, not in bare numbers", async () => {
  await initI18n("en");
  const days = { month: "short", day: "numeric" } as const;
  const range = (to: Date) => formatDateRange(new Date(2026, 2, 4), to, days);
  const said = async (language: string) => {
    await i18n.changeLanguage(language);
    return range(new Date(2026, 11, 29));
  };
  expect(await said("zh-Hans")).toBe("3月4日 – 12月29日");
  expect(range(new Date(2026, 2, 4))).toBe("3月4日");
  expect(await said("ja")).toBe("3月4日～12月29日");
  expect((await said("en")).replace(/\s/gu, " ")).toBe("Mar 4 – Dec 29");
});

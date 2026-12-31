import { beforeAll, expect, test } from "bun:test";
import { initI18n, loadWords, LOCALES, type AppLocale } from "@/i18n";
import type { Annotation } from "@/features/annotations/lib/annotation-types";
import {
  authorColumns,
  colophonFacts,
  colophonLocale,
  hanNumber,
  standsInColumns,
  taperLines,
  titleColumns,
  writeColophon,
} from "./colophon";
import { emptyBookStats, localDayKey, type BookReadingStats } from "./reading-stats";

beforeAll(() => initI18n("en"));

const day = (year: number, month: number, date: number) => new Date(year, month - 1, date, 12).getTime();
const HOUR = 3_600_000;

const marks = (highlights: number, notes: number) =>
  [...Array(highlights).fill({ type: "highlight" }), ...Array(notes).fill({ type: "note" })] as Annotation[];

/** Read on `days`, an hour each. */
const read = (...days: number[]): BookReadingStats => ({
  ...emptyBookStats("b"),
  firstStartedAt: days[0] ?? null,
  lastReadAt: days.at(-1) ?? null,
  totalMs: days.length * HOUR,
  daily: Object.fromEntries(days.map((at) => [localDayKey(at), HOUR])),
});

const finishedAt = (at: number) => ({ finishedAt: new Date(at).toISOString() });

async function write(locale: AppLocale, title: string, author: string, facts: ReturnType<typeof colophonFacts>) {
  return writeColophon({ title, author }, facts, locale, await loadWords(locale, "colophon"));
}

test("a colophon is written in the book's language, whatever the app's", () => {
  const at = (title: string, language: string | null, tag: string | null = null, app: AppLocale = "en") =>
    colophonLocale({ title, language, tag }, app);
  expect(at("Madame Bovary", "fr", "fr", "zh-Hans")).toBe("fr");
  expect(at("Dom Casmurro", "pt", "pt-PT")).toBe("pt-BR");
  expect(at("边城", "zh", "zh-CN", "fr")).toBe("zh-Hans");
  expect(at("呼蘭河傳", "zh", "zh-TW", "zh-Hans")).toBe("zh-Hant");
  // Untold, it is the Chinese the reader reads.
  expect(at("邊城", "zh", "zh", "zh-Hant")).toBe("zh-Hant");
  expect(at("こころ", "ja", "ja", "zh-Hans")).toBe("ja");
  // The file's tag is known before the language is worked out.
  expect(at("Der Prozess", null, "de-DE")).toBe("de");
  // Publishers' tools write `en` into Chinese books, and a PDF has no tag at all.
  expect(at("边城", "en", "en")).toBe("zh-Hans");
  expect(at("論文集", null, null, "ja")).toBe("ja");
  expect(at("메밀꽃 필 무렵", "en")).toBe("ko");
  // A language the app has no words in, for readers of one that has the same form and of one that has not.
  expect(at("De avonden", "nl", "nl", "de")).toBe("de");
  expect(at("De avonden", "nl", "nl", "zh-Hans")).toBe("en");
  expect(at("Field Notes", "und", null, "ja")).toBe("en");
});

test("it tells when the book was begun and finished, how long it took and what was marked", async () => {
  const facts = colophonFacts(
    finishedAt(day(2026, 12, 1)),
    true,
    read(day(2026, 10, 8), day(2026, 10, 9), day(2026, 12, 1)),
    marks(37, 12),
  );
  expect(await write("zh-Hans", "边城", "沈从文", facts)).toEqual({
    opening: "全书终",
    title: "边城",
    author: "沈从文　著",
    clauses: ["二〇二六年十月八日始读", "同年十二月一日读毕", "凡三日　三小时", "标注三十七处　笔记十二则"],
  });
  expect((await write("ja", "こころ", "夏目漱石", facts)).clauses).toEqual([
    "二〇二六年十月八日　読み始め",
    "同年十二月一日　読了",
    "三日間　三時間",
    "傍線三十七箇所　書き込み十二件",
  ]);
  const english = await write("en", "Emma", "Jane Austen", facts);
  expect([english.author, ...english.clauses].join(", ").replaceAll("\u00a0", " ")).toBe(
    "by Jane Austen, begun on 8 October, finished on 1 December 2026, in 3 hours of reading over 3 days, with 37 passages marked and 12 notes",
  );
  // The first of the month, and the article before a vowel.
  const spelled = async (locale: AppLocale) =>
    (await write(locale, "x", "", facts)).clauses.slice(0, 2).join(", ").replaceAll("\u00a0", " ");
  expect(await spelled("fr")).toBe("commencé le 8 octobre, achevé le 1er décembre 2026");
  expect(await spelled("it")).toBe("iniziato l’8 ottobre, finito il 1º dicembre 2026");
  expect(await spelled("de")).toBe("begonnen am 8. Oktober, beendet am 1. Dezember 2026");
  expect(await spelled("ru")).toBe("начата 8 октября, дочитана 1 декабря 2026 года");
  expect(await spelled("tr")).toBe("8 Ekim günü başlandı, 1 Aralık 2026 günü bitirildi");
});

test("what is not known is left out", async () => {
  // Its reading time never reached this device; the book did.
  const synced = colophonFacts(finishedAt(day(2026, 12, 1)), true, emptyBookStats("b"), []);
  expect((await write("zh-Hans", "边城", "", synced)).clauses).toEqual(["二〇二六年十二月一日读毕"]);
  // Nothing at all.
  expect(await write("en", "Emma", " ", colophonFacts({}, true, emptyBookStats("b"), []))).toMatchObject({
    author: null,
    clauses: [],
  });
  // Finished before this device's log begins: the last day it was read stands in.
  expect(colophonFacts({ finishedAt: null }, true, read(day(2026, 3, 1), day(2026, 4, 2)), []).finishedAt).toBe(
    day(2026, 4, 2),
  );
  // Not finished: it says when it was begun, and claims no end.
  const open = colophonFacts({}, false, read(day(2026, 10, 8), day(2026, 10, 9)), marks(0, 1));
  expect((await write("en", "Emma", "", open)).clauses.join(", ").replaceAll("\u00a0", " ")).toBe(
    "begun on 8 October 2026, in 2 hours of reading over 2 days, with 1 note",
  );
});

test("a book read in one day says so once, one read over a new year says both years", async () => {
  const sitting = colophonFacts(finishedAt(day(2026, 12, 1)), true, read(day(2026, 12, 1)), []);
  expect((await write("zh-Hans", "边城", "", sitting)).clauses).toEqual(["二〇二六年十二月一日一日读毕", "凡一小时"]);
  const winter = colophonFacts(finishedAt(day(2027, 1, 2)), true, read(day(2026, 12, 30), day(2027, 1, 2)), []);
  expect((await write("zh-Hans", "边城", "", winter)).clauses.slice(0, 2)).toEqual([
    "二〇二六年十二月三十日始读",
    "二〇二七年一月二日读毕",
  ]);
});

test("reading it again later is not part of the reading that finished it", () => {
  const facts = colophonFacts(
    finishedAt(day(2026, 3, 2)),
    true,
    read(day(2026, 3, 1), day(2026, 3, 2), day(2026, 8, 1), day(2026, 8, 2)),
    [],
  );
  expect(facts).toMatchObject({ days: 2, ms: 2 * HOUR, finishedAt: day(2026, 3, 2) });
});

test("Han numerals are written as they are read", () => {
  const written = [0, 7, 10, 12, 20, 23, 100, 105, 110, 119, 305, 1_000, 1_024].map((n) => hanNumber(n));
  expect(written).toEqual(
    "〇 七 十 十二 二十 二十三 一百 一百零五 一百一十 一百一十九 三百零五 一千 一千零二十四".split(" "),
  );
  expect([100, 105, 110, 1_024].map((n) => hanNumber(n, ""))).toEqual(["百", "百五", "百十", "千二十四"]);
});

test("the lines of a sentence run shorter to a point, and lose none of it", async () => {
  const facts = [
    colophonFacts(finishedAt(day(2026, 12, 1)), true, read(day(2026, 10, 8), day(2026, 10, 9)), marks(37, 12)),
    colophonFacts(finishedAt(day(2026, 12, 1)), true, read(day(2026, 10, 8), day(2026, 10, 9)), []),
    colophonFacts(finishedAt(day(2026, 12, 1)), true, emptyBookStats("b"), []),
  ];
  for (const locale of LOCALES.filter((each) => !standsInColumns(each)))
    for (const author of ["", "Ann Lee", "Fyodor Mikhailovich Dostoevsky"])
      for (const fact of facts) {
        const colophon = await write(locale, "x", author, fact);
        const text = [colophon.author, ...colophon.clauses].filter(Boolean).join(", ");
        const lines = taperLines(text);
        expect(lines.join(" ")).toBe(text);
        expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(38);
        // A year never starts a line without its month.
        expect(lines.filter((line) => /^\d{4}(?!년)\b/u.test(line) && locale !== "ru")).toEqual([]);
        if (lines.length > 2) expect(lines.at(-1)!.length).toBeLessThan(lines[0]!.length * 0.7);
      }
  // A long name and little to say: two lines, not a date wider than what stands above it.
  expect(taperLines("by Fyodor Mikhailovich Dostoevsky, finished on 29\u00a0December\u00a02026")).toEqual([
    "by Fyodor Mikhailovich Dostoevsky,",
    "finished on 29\u00a0December\u00a02026",
  ]);
  expect(taperLines("")).toEqual([]);
  expect(taperLines("alone")).toEqual(["alone"]);
});

test("a title takes as many columns as it needs, and breaks at its subtitle", () => {
  expect(titleColumns("边城")).toEqual({ lines: ["边城"], rem: 2.125 });
  expect(titleColumns("置身事内：中国政府与经济发展").lines).toEqual(["置身事内：", "中国政府与经济发展"]);
  // A Latin word is not broken, and no column begins with a comma.
  for (const title of [
    "SQL必知必会",
    "The Pragmatic Programmer 程序员修炼之道",
    "我们生活在巨大的差距里，也生活在希望之中",
    "一九八四年九月十三日某市图书馆扫描件第三稿最终版修订二零二六年十二月二十九日备份文件副本",
    "x".repeat(300),
  ]) {
    const { lines, rem } = titleColumns(title);
    expect(lines.length).toBeLessThanOrEqual(4);
    expect(rem).toBeGreaterThanOrEqual(1.125);
    for (const line of lines) expect(line).not.toMatch(/^[，。]/u);
  }
  expect(titleColumns("The Pragmatic Programmer 程序员修炼之道").lines.join(" ")).toContain("Programmer");
  expect(authorColumns("沈从文　著")).toEqual(["沈从文　著"]);
  expect(authorColumns("[哥伦比亚] 加西亚·马尔克斯 著；范晔 译")).toEqual([
    "[哥伦比亚] 加西亚·马尔克斯 著；",
    "范晔 译",
  ]);
});

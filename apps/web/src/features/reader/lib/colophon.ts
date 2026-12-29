/**
 * What a book's colophon says, and how it is set.
 *
 * The colophon closes a book in the book's own language and in the form its
 * printers used: ruled columns read down the page for Chinese and Japanese,
 * numbers in Han numerals; elsewhere "Here ends", the title, and lines that
 * each run shorter than the last. Only facts the reader's own library holds go
 * into it, and one it lacks is left out rather than guessed.
 */
import type { TFunction } from "i18next";
import { dateFormatter, isAppLocale, numberFormatter, type AppLocale } from "@/i18n";
import type { Annotation } from "@/features/annotations";
import type { LibraryBook } from "@/features/library";
import { normalizeBookLanguage } from "./book-language";
import { localDayKey, type BookReadingStats } from "./reading-stats";

type Words = TFunction<"colophon">;

const HAN_LOCALES: ReadonlySet<AppLocale> = new Set(["zh-Hans", "zh-Hant", "ja"]);

/** Whether a colophon in this language stands in ruled columns. */
export const standsInColumns = (locale: AppLocale) => HAN_LOCALES.has(locale);

/**
 * The language a book's colophon is written in. The title decides where its
 * script does, since publishers' language tags are often the tool's default
 * and a PDF has none; the tag decides the rest. A language the app has no
 * words in is given the app's own, or English for a reader whose language
 * would set a Latin title in columns.
 */
export function colophonLocale(
  book: { title: string; language: string | null | undefined; tag?: string | null },
  app: AppLocale,
): AppLocale {
  const { title } = book;
  const language = book.language ?? normalizeBookLanguage(book.tag);
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(title)) return "ja";
  if (/\p{Script=Hangul}/u.test(title)) return "ko";
  if (language === "ja") return "ja";
  if (language === "zh" || /\p{Script=Han}/u.test(title)) {
    if (/hant|tw|hk|mo/i.test(book.tag ?? "")) return "zh-Hant";
    if (/hans|cn|sg/i.test(book.tag ?? "")) return "zh-Hans";
    return language !== "zh" && standsInColumns(app) ? app : app === "zh-Hant" ? "zh-Hant" : "zh-Hans";
  }
  if (language === "pt") return "pt-BR";
  if (language && isAppLocale(language)) return language;
  return standsInColumns(app) || app === "ko" ? "en" : app;
}

export type ColophonFacts = {
  begunAt: number | null;
  /** Null while the reader is not done with the book. */
  finishedAt: number | null;
  /** Reading time and days up to the day it was finished; rereading it later is another reading. */
  ms: number;
  days: number;
  highlights: number;
  notes: number;
};

export function colophonFacts(
  book: Pick<LibraryBook, "finishedAt">,
  finished: boolean,
  stats: BookReadingStats,
  marks: readonly Annotation[],
): ColophonFacts {
  // A book finished before this device's log begins has no day; the last one it was read stands in.
  const finishedAt = !finished ? null : book.finishedAt ? Date.parse(book.finishedAt) : stats.lastReadAt;
  const until = finishedAt == null ? null : localDayKey(finishedAt);
  const days = Object.entries(stats.daily).filter(([day, ms]) => ms > 0 && (until == null || day <= until));
  const whole = days.length === Object.keys(stats.daily).length;
  const begunAt = stats.firstStartedAt;
  return {
    begunAt: begunAt != null && finishedAt != null && begunAt > finishedAt ? null : begunAt,
    finishedAt,
    ms: whole ? stats.totalMs : days.reduce((sum, [, ms]) => sum + ms, 0),
    days: days.length,
    highlights: marks.filter((mark) => mark.type === "highlight").length,
    notes: marks.filter((mark) => mark.type === "note").length,
  };
}

const DIGITS = "〇一二三四五六七八九";

/** 7 → 七, 23 → 二十三, 305 → 三百零五 (三百五 is 350 in speech); `zero` is what the language puts in a gap. */
export function hanNumber(value: number, zero = "零"): string {
  if (value === 0) return DIGITS[0]!;
  if (value >= 10_000) return String(value);
  let text = "";
  let gap = false;
  for (const [unit, name] of [
    [1000, "千"],
    [100, "百"],
    [10, "十"],
    [1, ""],
  ] as const) {
    const digit = Math.floor(value / unit) % 10;
    if (digit === 0) {
      gap = text !== "";
      continue;
    }
    if (gap) text += zero;
    gap = false;
    // 十二, not 一十二; Japanese also says 百, 千.
    const bare = digit === 1 && unit > 1 && (zero === "" || (unit === 10 && text === ""));
    text += (bare ? "" : DIGITS[digit]!) + name;
  }
  return text;
}

const inHanNumbers = (text: string, locale: AppLocale) =>
  text.replace(/\d+/g, (digits) => hanNumber(Number(digits), locale === "ja" ? "" : "零"));

function hanDate(at: number, since: number | null): string {
  const date = new Date(at);
  const sameYear = since != null && new Date(since).getFullYear() === date.getFullYear();
  const year = sameYear ? "同年" : `${String(date.getFullYear()).replace(/\d/g, (digit) => DIGITS[Number(digit)]!)}年`;
  return `${year}${hanNumber(date.getMonth() + 1)}月${hanNumber(date.getDate())}日`;
}

/** 14 hours and 20 minutes, in the language's own words; null for less than a minute. */
function duration(ms: number, locale: AppLocale, t: Words): string | null {
  const total = Math.round(ms / 60_000);
  if (total < 1) return null;
  const say = (value: number, unit: "hour" | "minute") => {
    const text = numberFormatter(locale, { style: "unit", unit, unitDisplay: "long" }).format(value);
    return standsInColumns(locale) ? text.replace(/\s|,/g, "").replace("分钟", "分").replace("分鐘", "分") : text;
  };
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours === 0) return say(minutes, "minute");
  if (minutes === 0) return say(hours, "hour");
  return t("hoursMinutes", { hours: say(hours, "hour"), minutes: say(minutes, "minute") });
}

/** The first of the month, and the article before a vowel, as the language writes them; a number keeps its noun. */
function spell(written: string, locale: AppLocale): string {
  const text = written.replace(/(\d\.?) (?=\p{L})/gu, "$1\u00a0");
  if (locale === "fr") return text.replace(/\ble 1\u00a0/u, "le 1er\u00a0");
  if (locale === "it") return text.replace(/\bil (?=(?:8|11)\u00a0)/u, "l’").replace(/\bil 1\u00a0/u, "il 1º\u00a0");
  if (locale === "pt-BR") return text.replace(/\bem 1\u00a0de/u, "em 1º\u00a0de");
  if (locale === "ru") return text.replace(/\sг\.$/u, "\u00a0года");
  return text;
}

export type Colophon = {
  /** "Here ends": what a page of columns has for its reader's ears only. */
  opening: string;
  title: string;
  author: string | null;
  /** Each a column, or a clause of the sentence. */
  clauses: string[];
};

export function writeColophon(
  book: Pick<LibraryBook, "title" | "author">,
  facts: ColophonFacts,
  locale: AppLocale,
  t: Words,
): Colophon {
  const columns = standsInColumns(locale);
  const { begunAt, finishedAt, days, highlights, notes } = facts;
  const oneDay = begunAt != null && finishedAt != null && localDayKey(begunAt) === localDayKey(finishedAt);
  const sameYear =
    begunAt != null && finishedAt != null && new Date(begunAt).getFullYear() === new Date(finishedAt).getFullYear();
  // Day before month, as a sentence takes it; the year once, with the later date.
  const latinDate = (at: number, year: boolean) =>
    dateFormatter(locale === "en" ? "en-GB" : locale, {
      day: "numeric",
      month: "long",
      ...(year ? { year: "numeric" } : {}),
    })
      .format(at)
      // Held together: 29 December 2026, 29 de diciembre | de 2026, 29 декабря | 2026 г., 2026년 | 12월 29일.
      .replace(/ (?=\d{4}$)/u, "\u00a0")
      .replace(/ de (?=\p{L})/u, "\u00a0de\u00a0")
      .replace("월 ", "월\u00a0");
  const time = duration(facts.ms, locale, t);

  const clauses: string[] = [];
  if (oneDay) {
    clauses.push(t("oneDay", { date: columns ? hanDate(finishedAt, null) : latinDate(finishedAt, true) }));
  } else {
    if (begunAt != null)
      clauses.push(t("begun", { date: columns ? hanDate(begunAt, null) : latinDate(begunAt, !sameYear) }));
    if (finishedAt != null)
      clauses.push(t("finished", { date: columns ? hanDate(finishedAt, begunAt) : latinDate(finishedAt, true) }));
  }
  if (time) clauses.push(days > 1 ? t("readOver", { time, count: days }) : t("read", { time }));
  if (highlights && notes)
    clauses.push(`${t("marks", { count: highlights })}${columns ? "　" : " "}${t("andNotes", { count: notes })}`);
  else if (highlights) clauses.push(t("marks", { count: highlights }));
  else if (notes) clauses.push(t("notes", { count: notes }));
  const author = book.author.trim();
  // 著 is already there where the publisher wrote who wrote and who translated.
  const credited = columns && /[著译譯訳編编]\s*$/u.test(author);
  return {
    opening: t("opening"),
    title: book.title,
    author: !author ? null : credited ? author : t("by", { author }),
    clauses: clauses.map((clause) => (columns ? inHanNumbers(clause, locale) : spell(clause, locale))),
  };
}

/** How wide a word is set, in small Latin letters: a Hangul syllable takes two, Cyrillic a little more than one. */
const width = (text: string) =>
  Array.from(text).reduce(
    (sum, letter) => sum + (/\p{Script=Hangul}/u.test(letter) ? 1.9 : /\p{Script=Cyrillic}/u.test(letter) ? 1.12 : 1),
    0,
  );

/**
 * Break a sentence into lines that each run shorter than the one before, as
 * printers closed a book. Tries every number of lines and keeps the breaks that
 * come nearest to an even slope.
 */
export function taperLines(text: string, { widest = 36, narrowest = 9 } = {}): string[] {
  const words = text.split(" ").filter(Boolean);
  if (words.length < 2) return words;
  const widths = words.map(width);
  const span = (from: number, to: number) =>
    widths.slice(from, to).reduce((sum, value) => sum + value, 0) + (to - from - 1);
  const total = span(0, words.length);
  let best: { cost: number; breaks: number[] } | null = null;
  const most = Math.min(words.length, Math.ceil(total / narrowest));
  for (let count = 1; count <= most; count++) {
    // The slope this many lines have to follow for the text to fill them.
    const top = Math.min(widest, (2 * total) / count - narrowest);
    if (top < narrowest) break;
    // More than such a slope holds is still set in fewer lines, with a blunter foot.
    const foot = Math.max(narrowest, (2 * total) / count - top);
    if (foot > top) continue;
    const ideal = (line: number) => (count === 1 ? total : top - (line * (top - foot)) / (count - 1));
    // cost[i]: the best setting of the first `i` words in `line` lines.
    let cost = new Array<number>(words.length + 1).fill(Infinity);
    cost[0] = 0;
    const from: number[][] = [];
    for (let line = 0; line < count; line++) {
      const next = new Array<number>(words.length + 1).fill(Infinity);
      const back = new Array<number>(words.length + 1).fill(0);
      for (let end = line + 1; end <= words.length; end++)
        for (let start = line; start < end; start++) {
          if (cost[start] === Infinity) continue;
          const length = span(start, end);
          if (length > widest + 2 && end - start > 1) continue;
          const value = cost[start]! + (length - ideal(line)) ** 2;
          if (value < next[end]!) {
            next[end] = value;
            back[end] = start;
          }
        }
      cost = next;
      from.push(back);
    }
    const breaks = [words.length];
    for (let line = count - 1; line >= 0; line--) breaks.unshift(from[line]![breaks[0]!]!);
    if (cost[words.length] === Infinity) continue;
    // A line that runs past the one above it breaks the shape; one line is no shape at all.
    // Short lines stacked high make a column, not a point: a wide first line is worth a little.
    let value =
      cost[words.length]! / count + (count === 1 ? 40 : 0) + 0.12 * ((widest - top) ** 2 + (foot - narrowest) ** 2);
    for (let line = 1; line < count; line++) {
      const over = span(breaks[line]!, breaks[line + 1]!) - span(breaks[line - 1]!, breaks[line]!);
      if (over > 0) value += 30 + over ** 2;
    }
    if (!best || value < best.cost) best = { cost: value, breaks };
  }
  if (!best) return [text];
  const { breaks } = best;
  return breaks.slice(1).map((end, line) => words.slice(breaks[line], end).join(" "));
}

/** The width of the widest of `lines`, for the type to be sized to the room it has. */
export const widestLine = (lines: readonly string[]) => Math.max(1, ...lines.map(width));

/** What a ruled column holds: characters down it, at the size the words are set in. */
const COLUMN_REM = 16.5;
const TITLE_TRACKING = 0.2;
const NEVER_FIRST = /^[，。、：；！？）》」』〉…—·]/u;

/** A CJK character stands as tall as it is wide; Latin letters lie along the column. */
const height = (text: string) =>
  Array.from(text).reduce((sum, letter) => sum + (/[\u0020-\u024f]/u.test(letter) ? 0.55 : 1), 0);

function breakDown(text: string, columns: number, capacity: number): string[] | null {
  if (height(text) <= capacity) return [text];
  if (columns < 2) return null;
  // A subtitle takes a column of its own where it can.
  const subtitle = /^(.+?(?:：|——|: |；|; | \(|（))(.+)$/u.exec(text);
  if (subtitle) {
    const opens = /[(（]$/u.test(subtitle[1]!) ? subtitle[1]!.slice(-1) : "";
    const first = subtitle[1]!.slice(0, subtitle[1]!.length - opens.length).trim();
    const rest = breakDown(opens + subtitle[2]!, columns - 1, capacity);
    if (height(first) <= capacity && rest) return [first, ...rest];
  }
  const pieces = text.match(/[\u0021-\u024f]+|\s+|./gu) ?? [];
  const most = Math.max(height(text) / columns, Math.min(capacity, height(text) / Math.ceil(height(text) / capacity)));
  const lines: string[] = [];
  let line = "";
  for (const piece of pieces) {
    if (line && height(line + piece) > most + 0.5 && !NEVER_FIRST.test(piece)) {
      lines.push(line.trim());
      line = "";
    }
    line += piece;
  }
  if (line.trim()) lines.push(line.trim());
  return lines.length <= columns && lines.every((each) => height(each) <= capacity + 1) ? lines : null;
}

/** A title as it stands in its column: as large as it can be, over more than one line only when it is long. */
export function titleColumns(title: string): { lines: string[]; rem: number } {
  for (const [rem, columns] of [
    [2.125, 1],
    [1.75, 1],
    [1.5, 2],
    [1.125, 3],
  ] as const) {
    const lines = breakDown(title, columns, COLUMN_REM / (rem * (1 + TITLE_TRACKING)));
    if (lines) return { lines, rem };
  }
  // Longer than any title page would carry: a file's name, most likely.
  const kept = Array.from(title).slice(0, 32).join("");
  return { lines: breakDown(`${kept}…`, 4, COLUMN_REM / (1.125 * (1 + TITLE_TRACKING))) ?? [kept], rem: 1.125 };
}

/** Who wrote it, in a column at the size of the text; those who edited and translated it may take a second. */
export function authorColumns(author: string): string[] {
  const kept = Array.from(author).slice(0, 30).join("");
  return breakDown(author, 2, COLUMN_REM) ?? breakDown(`${kept}…`, 2, COLUMN_REM) ?? [`${kept}…`];
}

/** The space between the characters of columns whose longest is `clauses`' longest, in em. */
export const columnTracking = (clauses: readonly string[]) =>
  Math.max(0, Math.min(0.14, COLUMN_REM / Math.max(1, ...clauses.map(height)) - 1));

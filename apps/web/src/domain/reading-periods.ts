/**
 * What a trailing week, month, year or the whole of the reading time amounts
 * to: totals, bars, streaks and records, for the Agent and for plugins
 * (`reading-insights`). Pure functions of the store and a clock.
 *
 * All day math is local-calendar based, matching `localDayKey`, so figures line
 * up with the reader's wall clock and never drift across time zones.
 */
import { localDayKey, type DailyReadingMap, type ReadingStatsStore } from "../features/reader/lib/reading-stats";

/** Midnight-to-midnight day index of a `YYYY-MM-DD` key, DST-proof. */
function dayIndexFromKey(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  date.setUTCHours(0, 0, 0, 0);
  return Math.floor(date.getTime() / 86_400_000);
}

// Date's numeric constructor interprets years 0..99 as 1900..1999.
function localCalendarDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setFullYear(year, month, day);
  date.setHours(0, 0, 0, 0);
  return date;
}

/** The local-day key `offset` days before `now` (offset 0 = today). */
function dayKeyAtOffset(now: number, offset: number): string {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - offset);
  return localDayKey(d.getTime());
}

/** Merge every book's daily map into one combined local-day → ms map. */
function aggregateDaily(store: ReadingStatsStore): DailyReadingMap {
  const merged: DailyReadingMap = {};
  for (const stats of Object.values(store)) {
    for (const [day, ms] of Object.entries(stats.daily)) {
      merged[day] = (merged[day] ?? 0) + ms;
    }
  }
  return merged;
}

/** Count of distinct calendar days with any recorded reading. */
function distinctDaysRead(daily: DailyReadingMap): number {
  let count = 0;
  for (const ms of Object.values(daily)) {
    if (ms > 0) count += 1;
  }
  return count;
}

/**
 * Current and longest run of consecutive days with reading. The current streak
 * counts back from today; a day with no reading *yet today* doesn't break it
 * (it resumes from yesterday), so an active streak survives until a full empty
 * day passes.
 */
function readingStreak(daily: DailyReadingMap, now: number): { current: number; longest: number } {
  let current = 0;
  const startOffset = (daily[localDayKey(now)] ?? 0) > 0 ? 0 : 1;
  for (let i = startOffset; ; i += 1) {
    if ((daily[dayKeyAtOffset(now, i)] ?? 0) > 0) current += 1;
    else break;
  }

  const indices = Object.keys(daily)
    .filter((key) => (daily[key] ?? 0) > 0)
    .map(dayIndexFromKey)
    .sort((a, b) => a - b);

  let longest = 0;
  let run = 0;
  let prev: number | null = null;
  for (const idx of indices) {
    run = prev !== null && idx - prev === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
    prev = idx;
  }

  return { current, longest };
}

/** Earliest local day with any recorded reading, or `null`. */
function earliestReadingDay(daily: DailyReadingMap): Date | null {
  let min: string | null = null;
  for (const [key, ms] of Object.entries(daily)) {
    if (!(ms > 0)) continue;
    // ISO `YYYY-MM-DD` keys sort lexically the same as chronologically.
    if (min === null || key < min) min = key;
  }
  if (min === null) return null;
  const [y, m, d] = min.split("-").map(Number);
  return localCalendarDate(y, m - 1, d);
}

// ── Period scoping ────────────────────────────────────────────────────────────

export type StatsPeriod = "week" | "month" | "year" | "all";

/** Trailing-window length in days for each fixed period ("all" is unbounded). */
const PERIOD_DAYS: Record<Exclude<StatsPeriod, "all">, number> = {
  week: 7,
  month: 30,
  year: 365,
};

/** Sum of daily reading over `count` days starting `fromOffset` days ago. */
function sumDailyWindow(daily: DailyReadingMap, now: number, fromOffset: number, count: number): number {
  let total = 0;
  for (let i = fromOffset; i < fromOffset + count; i += 1) {
    total += daily[dayKeyAtOffset(now, i)] ?? 0;
  }
  return total;
}

/** The set of local-day keys inside the trailing `days`-day window (incl. today). */
function windowDayKeys(now: number, days: number): Set<string> {
  const keys = new Set<string>();
  for (let i = 0; i < days; i += 1) keys.add(dayKeyAtOffset(now, i));
  return keys;
}

/** Roll a daily map up into `YYYY-MM` month totals. */
function dailyByMonth(daily: DailyReadingMap): Map<string, number> {
  const months = new Map<string, number>();
  for (const [key, ms] of Object.entries(daily)) {
    const mk = key.slice(0, 7);
    months.set(mk, (months.get(mk) ?? 0) + ms);
  }
  return months;
}

export type StatsBar = {
  /** The day or the month it stands for. */
  key: string;
  ms: number;
  /** The one "now" is in. */
  isCurrent: boolean;
};

/** One bar per day over the trailing `days` days, oldest→newest, ending today. */
function dailyBars(daily: DailyReadingMap, now: number, days: number): StatsBar[] {
  const todayKey = localDayKey(now);
  return Array.from({ length: days }, (_, index) => {
    const key = dayKeyAtOffset(now, days - 1 - index);
    return { key, ms: daily[key] ?? 0, isCurrent: key === todayKey };
  });
}

/** One bar per calendar month over the trailing `months` months, ending this month. */
function monthlyBars(daily: DailyReadingMap, now: number, months: number): StatsBar[] {
  const byMonth = dailyByMonth(daily);
  const base = new Date(now);
  const curY = base.getFullYear();
  const curM = base.getMonth();
  const bars: StatsBar[] = [];
  for (let i = months - 1; i >= 0; i -= 1) {
    const d = localCalendarDate(curY, curM - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth();
    const mk = `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}`;
    bars.push({ key: mk, ms: byMonth.get(mk) ?? 0, isCurrent: i === 0 });
  }
  return bars;
}

/** Whole-month span from the earliest reading month through now (capped). */
function monthsSpan(daily: DailyReadingMap, now: number): number {
  const earliest = earliestReadingDay(daily);
  if (!earliest) return 1;
  const a = new Date(now);
  const span = (a.getFullYear() - earliest.getFullYear()) * 12 + (a.getMonth() - earliest.getMonth()) + 1;
  return Math.min(Math.max(span, 1), 36);
}

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mon..Sun, indexing Date.getDay()

/** Reading time summed by weekday (Mon→Sun) over the given daily map. */
function weekdayDistribution(daily: DailyReadingMap): number[] {
  const byDow = new Array<number>(7).fill(0);
  for (const [key, ms] of Object.entries(daily)) {
    const [y, m, d] = key.split("-").map(Number);
    byDow[localCalendarDate(y, m - 1, d).getDay()] += ms;
  }
  return WEEKDAY_ORDER.map((dow) => byDow[dow]);
}

/** All-time reading time by local hour-of-day (length 24), summed across books. */
export function aggregateByHour(store: ReadingStatsStore): number[] {
  const buckets = new Array(24).fill(0);
  for (const stats of Object.values(store)) {
    for (let h = 0; h < 24; h += 1) buckets[h] += stats.byHour[h] ?? 0;
  }
  return buckets;
}

export type PeriodInsights = {
  period: StatsPeriod;
  totalMs: number;
  daysRead: number;
  booksRead: number;
  /** Average over active (read) days. */
  avgPerDayMs: number;
  /** Change vs the immediately preceding window of equal length; null if N/A. */
  deltaPct: number | null;
  bars: StatsBar[];
  /** Monday to Sunday. */
  weekdayMs: number[];
};

/** Headline rollup for one time period. */
export function computePeriodInsights(store: ReadingStatsStore, period: StatsPeriod, now: number): PeriodInsights {
  const daily = aggregateDaily(store);

  if (period === "all") {
    const daysRead = distinctDaysRead(daily);
    let totalMs = 0;
    let booksRead = 0;
    for (const stats of Object.values(store)) {
      totalMs += stats.totalMs;
      if (stats.totalMs > 0) booksRead += 1;
    }
    return {
      period,
      totalMs,
      daysRead,
      booksRead,
      avgPerDayMs: daysRead > 0 ? Math.round(totalMs / daysRead) : 0,
      deltaPct: null,
      bars: monthlyBars(daily, now, monthsSpan(daily, now)),
      weekdayMs: weekdayDistribution(daily),
    };
  }

  const days = PERIOD_DAYS[period];
  const keys = windowDayKeys(now, days);
  const totalMs = sumDailyWindow(daily, now, 0, days);
  const prevMs = sumDailyWindow(daily, now, days, days);

  let daysRead = 0;
  for (const key of keys) if ((daily[key] ?? 0) > 0) daysRead += 1;

  let booksRead = 0;
  for (const stats of Object.values(store)) {
    for (const key of Object.keys(stats.daily)) {
      if (keys.has(key) && stats.daily[key] > 0) {
        booksRead += 1;
        break;
      }
    }
  }

  const windowDaily: DailyReadingMap = {};
  for (const key of keys) {
    const ms = daily[key];
    if (ms) windowDaily[key] = ms;
  }

  const windowStart = new Date(now);
  windowStart.setDate(windowStart.getDate() - days + 1);
  const end = new Date(now);
  const monthCount = (end.getFullYear() - windowStart.getFullYear()) * 12 + end.getMonth() - windowStart.getMonth() + 1;

  return {
    period,
    totalMs,
    daysRead,
    booksRead,
    avgPerDayMs: daysRead > 0 ? Math.round(totalMs / daysRead) : 0,
    deltaPct: prevMs > 0 ? (totalMs - prevMs) / prevMs : null,
    bars: period === "year" ? monthlyBars(windowDaily, now, monthCount) : dailyBars(daily, now, days),
    weekdayMs: weekdayDistribution(windowDaily),
  };
}

// ── Achievements ──────────────────────────────────────────────────────────────

/** Cumulative-time milestones (ms): 1h, 5h, 10h, 25h, 50h, 100h, 250h, 500h. */
const TIME_MILESTONES_MS = [1, 5, 10, 25, 50, 100, 250, 500].map((h) => h * 3_600_000);

/** The next unreached cumulative-time milestone, or null once all are passed. */
export function nextTimeMilestone(totalMs: number): number | null {
  return TIME_MILESTONES_MS.find((ms) => ms > totalMs) ?? null;
}

export type AchievementFacts = {
  totalMs: number;
  currentStreak: number;
  longestStreak: number;
  bestDayMs: number;
  bestDayKey: string | null;
  daysRead: number;
  booksRead: number;
  mostReadBookId: string | null;
  mostReadBookMs: number;
};

/** All-time records. */
export function computeAchievements(store: ReadingStatsStore, now: number): AchievementFacts {
  const daily = aggregateDaily(store);
  const streak = readingStreak(daily, now);

  let bestDayMs = 0;
  let bestDayKey: string | null = null;
  for (const [key, ms] of Object.entries(daily)) {
    if (ms > bestDayMs) {
      bestDayMs = ms;
      bestDayKey = key;
    }
  }

  let totalMs = 0;
  let booksRead = 0;
  let mostReadBookId: string | null = null;
  let mostReadBookMs = 0;
  for (const stats of Object.values(store)) {
    totalMs += stats.totalMs;
    if (stats.totalMs > 0) booksRead += 1;
    if (stats.totalMs > mostReadBookMs) {
      mostReadBookMs = stats.totalMs;
      mostReadBookId = stats.bookId;
    }
  }

  return {
    totalMs,
    currentStreak: streak.current,
    longestStreak: streak.longest,
    bestDayMs,
    bestDayKey,
    daysRead: distinctDaysRead(daily),
    booksRead,
    mostReadBookId,
    mostReadBookMs,
  };
}

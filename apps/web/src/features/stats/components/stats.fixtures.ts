/**
 * A year and a half of one reader's books, for the stats stories.
 *
 * It ends today: the page reads the clock itself, and a history that ended on
 * some day in the past would leave its latest month emptier each time. What was
 * read on which day comes from a fixed seed, so its shape stays the same.
 * Nothing in the product imports this.
 */
import type { Annotation } from "@/features/annotations";
import type { LibraryBook } from "@/features/library/lib/library-types";
import {
  emptyBookStats,
  localDayKey,
  type BookReadingStats,
  type ReadingStatsStore,
} from "@/features/reader/lib/reading-stats";
import type { StatsMarks } from "../hooks/useStatsMarks";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const today = new Date();
today.setHours(12, 0, 0, 0);
const daysAgo = (count: number) => {
  const date = new Date(today);
  date.setDate(date.getDate() - count);
  return date;
};

type Run = {
  id: string;
  title: string;
  author: string;
  /** The ground and the ink of its cover; absent for a book without a picture. */
  cover?: [ground: string, ink: string];
  /** From and to, in days ago; the share of days read; the minutes of such a day. */
  read: [number, number, number, number];
  /** 100 is finished, on the last day it was read. */
  percent: number;
};

const RUNS: Run[] = [
  {
    id: "karamazov",
    title: "The Brothers Karamazov",
    author: "Fyodor Dostoyevsky",
    cover: ["#6b2a22", "#f3e6cf"],
    read: [26, 0, 0.7, 46],
    percent: 64,
  },
  {
    id: "walden",
    title: "Walden",
    author: "Henry David Thoreau",
    cover: ["#50654c", "#eef0e4"],
    read: [40, 9, 0.45, 28],
    percent: 100,
  },
  {
    id: "sushi",
    title: "苏轼词选",
    author: "苏轼",
    cover: ["#b9ab86", "#2a2620"],
    read: [90, 4, 0.3, 18],
    percent: 71,
  },
  {
    id: "emma",
    title: "Emma",
    author: "Jane Austen",
    cover: ["#d9b45a", "#2b2118"],
    read: [82, 44, 0.75, 52],
    percent: 100,
  },
  { id: "heike", title: "平家物語", author: "作者不詳", read: [150, 84, 0.5, 38], percent: 100 },
  {
    id: "origin",
    title: "On the Origin of Species",
    author: "Charles Darwin",
    cover: ["#2f4a5a", "#e8eef0"],
    read: [190, 120, 0.4, 41],
    percent: 57,
  },
  {
    id: "nahan",
    title: "呐喊",
    author: "鲁迅",
    cover: ["#a3352a", "#f7e9d8"],
    read: [170, 158, 0.9, 33],
    percent: 100,
  },
  {
    id: "frankenstein",
    title: "Frankenstein; or, The Modern Prometheus",
    author: "Mary Shelley",
    cover: ["#22262b", "#cfd4d8"],
    read: [225, 196, 0.8, 47],
    percent: 100,
  },
  {
    id: "meditations",
    title: "Meditations",
    author: "Marcus Aurelius",
    cover: ["#e9e4d8", "#33302a"],
    read: [420, 20, 0.12, 14],
    percent: 88,
  },
  {
    id: "middlemarch",
    title: "Middlemarch",
    author: "George Eliot",
    cover: ["#7a6b8a", "#f1edf4"],
    read: [330, 228, 0.72, 58],
    percent: 100,
  },
  { id: "tale", title: "A Tale of Two Cities", author: "Charles Dickens", read: [520, 350, 0.35, 30], percent: 100 },
];

/** Knuth's integer hash: the same reader every time. */
const chance = (value: number) => ((value * 2_654_435_761) >>> 0) / 0xffffffff;

function historyOf({ id, read: [from, to, density, minutes] }: Run, index: number): BookReadingStats {
  const stats = emptyBookStats(id);
  for (let ago = from; ago >= to; ago -= 1) {
    const roll = chance((index + 1) * 7919 + ago);
    // The ends are read, so that a finished book is finished on a day it was read.
    if (ago !== from && ago !== to && roll > density) continue;
    const at = daysAgo(ago).getTime();
    const ms = Math.max(4, Math.round(minutes * (0.4 + chance(ago * 31 + index) * 1.4))) * MINUTE;
    stats.daily[localDayKey(at)] = ms;
    stats.totalMs += ms;
    stats.byHour[21] += ms;
    stats.firstStartedAt ??= at;
    stats.lastReadAt = at;
  }
  return stats;
}

function drawnCover(title: string, [ground, ink]: [string, string]): string {
  const lines = title.split(/[;:]/)[0]!.match(/.{1,11}(?:\s|$)|\S+/gu) ?? [title];
  const text = lines.map((line, index) => `<tspan x="20" y="${70 + index * 34}">${line.trim()}</tspan>`).join("");
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="${ground}"/><rect x="20" y="24" width="160" height="1.5" fill="${ink}"/><text fill="${ink}" font-family="Georgia, serif" font-size="27">${text}</text></svg>`,
  )}`;
}

export const sampleBooks: LibraryBook[] = RUNS.map(({ id, title, author, cover, percent, read }) => ({
  id,
  title,
  author,
  format: "epub",
  fileName: `${id}.epub`,
  mimeType: "application/epub+zip",
  fileSize: 1_400_000,
  coverUrl: cover ? drawnCover(title, cover) : null,
  coverStatus: cover ? "ready" : "none",
  coverBlobKey: null,
  coverLocal: !!cover,
  fileLocal: true,
  annotationCount: 0,
  coverVersion: null,
  createdAt: new Date(today.getTime() - 540 * DAY).toISOString(),
  updatedAt: today.toISOString(),
  lastOpenedAt: daysAgo(read[1]).toISOString(),
  progressPercent: percent,
  readingStatus: percent === 100 ? "finished" : "reading",
  finishedAt: percent === 100 ? daysAgo(read[1]).toISOString() : null,
  progress: null,
}));

export const sampleStore: ReadingStatsStore = Object.fromEntries(
  RUNS.map((run, index) => [run.id, historyOf(run, index)]),
);

/** Someone who opened their first book this week. */
export const freshStore: ReadingStatsStore = {
  walden: {
    ...emptyBookStats("walden"),
    totalMs: 41 * MINUTE,
    daily: { [localDayKey(daysAgo(1).getTime())]: 29 * MINUTE, [localDayKey(today.getTime())]: 12 * MINUTE },
  },
};

/** The month the stories show: this one, or the last where this one has only just begun. */
export const sampleMonth = localDayKey(daysAgo(11).getTime()).slice(0, 7);

const mark = (ago: number, bookId: string, text: string, content?: string): Annotation => ({
  id: `${bookId}-${ago}-${text.length}`,
  bookId,
  cfiRange: null,
  chapterHref: null,
  text,
  createdAt: daysAgo(ago).toISOString(),
  updatedAt: daysAgo(ago).toISOString(),
  ...(content === undefined ? { type: "highlight", color: "yellow", style: "highlight" } : { type: "note", content }),
});

export const sampleMarks: StatsMarks = {
  span: { first: localDayKey(daysAgo(500).getTime()), last: localDayKey(daysAgo(11).getTime()) },
  marks: [
    mark(18, "walden", "Simplify, simplify."),
    mark(
      12,
      "karamazov",
      "And what’s strange, what would be marvelous, is not that God should really exist; the marvel is that such an idea could enter the head of such a savage, vicious beast as man.",
    ),
    mark(12, "sushi", "回首向来萧瑟处，归去，也无风雨也无晴。"),
    mark(11, "karamazov", "Above all, don’t lie to yourself."),
    mark(
      11,
      "karamazov",
      "The awful thing is that beauty is mysterious as well as terrible.",
      "Read this one again when it is quiet.",
    ),
  ],
  failure: null,
  retry: () => {},
};

export const noMarks: StatsMarks = { span: null, marks: [], failure: null, retry: () => {} };

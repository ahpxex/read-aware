import { beforeEach, expect, test } from "bun:test";
import type { PluginContext } from "@read-aware/plugin-types";
import plugin from "./index";

type Asked = { provide(input: unknown): Promise<unknown>; state?: { visible: boolean } };
const MINUTE = 60_000;

let registered: Map<string, Asked>;
let states: { revision: number; visible: boolean }[];
let settings: Record<string, unknown>;
let changed: () => Promise<void>;
let extracted: string[];
/** Tells the plugin that a sitting was written down. */
let sat: () => void;
/** What the reader did with their books, by id. */
let stats: Record<string, { progressPercent: number; totalMs: number; lastReadAt?: string; status?: string }>;
/** Books whose text can be read, by their characters a chapter. */
let texts: Record<string, number[]>;
let sample: string;

function context(locale = "en") {
  const registry = {
    register(item: { id: string } & Asked) {
      registered.set(item.id, item);
      return {
        dispose() {},
        updateState: async (state: { revision: number; visible: boolean }) => (
          states.push(state), { status: "applied" }
        ),
      };
    },
  };
  return {
    locale,
    contributions: { readerStatus: registry, contentsLabels: registry, bookLabels: registry },
    services: {
      storage: {
        get: () => settings,
        onChange: (handler: () => Promise<void>) => ((changed = handler), { dispose() {} }),
      },
    },
    domains: {
      library: {
        queries: {
          books: {
            getTextState: async (bookId: string) => ({ status: texts[bookId] ? "ready" : "unprepared" }),
            getToc: async (bookId: string) => {
              extracted.push(bookId);
              return (texts[bookId] ?? []).map((chars, index) => ({ index, chars }));
            },
            getChapterText: async () => sample,
          },
        },
      },
      reading: {
        events: { subscribe: (_event: string, handler: () => void) => ((sat = handler), { dispose() {} }) },
        queries: {
          stats: {
            forBook: async (bookId: string) => (stats[bookId] ? { bookId, ...stats[bookId] } : null),
            list: async () => Object.entries(stats).map(([bookId, book]) => ({ bookId, ...book })),
          },
        },
      },
    },
  } as unknown as PluginContext;
}

const start = (locale?: string) => plugin.activate(context(locale));
const place = (fraction: number, chapter: { start: number; end: number } | null = null) => ({
  book: { id: "book", title: "Book" },
  place: { fraction, page: 1, pages: 10, chapter: chapter && { title: "One", ...chapter } },
});
const says = (id: string, input: unknown) => registered.get(id)!.provide(input);

beforeEach(() => {
  registered = new Map();
  states = [];
  settings = {};
  extracted = [];
  stats = {};
  // 100 ordinary minutes.
  texts = { book: [70_000, 70_000] };
  sample = "It was the best of times";
});

test("the strips say what is left of the chapter and of the book", async () => {
  await start();
  expect(await says("chapter", place(0.1, { start: 0, end: 0.2 }))).toBe("10 min left in chapter");
  expect(await says("book", place(0.1))).toBe("1 hr 30 min left in book");
  // No contents, no chapter to speak of.
  expect(await says("chapter", place(0.1))).toBeNull();
});

test("in the reader's language, with its own words for the time", async () => {
  await start("zh-Hans");
  sample = "话说天下大势";
  texts = { book: [20_000, 20_000] };
  expect(await says("chapter", place(0.1, { start: 0, end: 0.2 }))).toBe("本章还剩10分钟");
});

test("the contents say how long each chapter takes, leaving out what takes none", async () => {
  await start();
  const entries = [
    { id: "cover", label: "Cover", depth: 0, start: 0, end: 0.004 },
    { id: "one", label: "One", depth: 0, start: 0.004, end: 0.5 },
    { id: "lost", label: "Lost", depth: 0 },
  ];
  expect(await says("chapters", { book: { id: "book", title: "Book" }, entries })).toEqual({ one: "50 min" });
});

test("a slow reader is told more, and the book's own reading counts most", async () => {
  stats = { other: { progressPercent: 100, totalMs: 200 * MINUTE, lastReadAt: "2027-01-01" } };
  texts.other = [140_000];
  await start();
  // (30 + 200) / (30 + 100) times the ordinary pace.
  expect(await says("book", place(0.5))).toBe("1 hr 30 min left in book");
});

test("another book's text is never taken out for the sake of an estimate", async () => {
  stats = { unread: { progressPercent: 50, totalMs: 30 * MINUTE, lastReadAt: "2027-01-01" } };
  await start();
  await says("book", place(0.5));
  expect(extracted).toEqual(["book"]);
});

test("a book without text says nothing until its own reading tells", async () => {
  texts = { book: [] };
  await start();
  expect(await says("book", place(0.5))).toBeNull();
  registered.clear();
  stats = { book: { progressPercent: 50, totalMs: 50 * MINUTE } };
  await start();
  expect(await says("book", place(0.5))).toBe("50 min left in book");
});

test("the times in the contents can be switched off and on", async () => {
  settings = { contents: false };
  await start();
  expect(registered.get("chapters")!.state!.visible).toBe(false);
  settings = { contents: true };
  await changed();
  expect(states).toEqual([{ revision: 1, visible: true, enabled: true } as never]);
});

test("the shelf says what is left of the books being read, and goes by no text that is not there", async () => {
  stats = {
    book: { progressPercent: 50, totalMs: 50 * MINUTE },
    done: { progressPercent: 100, totalMs: 100 * MINUTE, status: "finished" },
    closed: { progressPercent: 10, totalMs: 9 * MINUTE },
    elsewhere: { progressPercent: 50, totalMs: 50 * MINUTE },
  };
  texts.done = [140_000];
  texts.elsewhere = [140_000];
  await start();
  expect(await says("left", { bookIds: ["book", "done", "closed", "new"] })).toEqual({ book: "50 min left" });
  expect(extracted).not.toContain("closed");
});

test("the shelf is told anew once a sitting has settled", async () => {
  await start();
  sat();
  sat();
  await new Promise((resolve) => setTimeout(resolve, 2_200));
  expect(states).toEqual([{ revision: 1, visible: true, enabled: true } as never]);
});

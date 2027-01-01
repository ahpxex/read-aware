import { describe, expect, spyOn, test } from "bun:test";
import { searchChapters, searchChaptersAsync, searchTurnRecords, type ChapterLike } from "./text-search";
import vectors from "./text-search-vectors.json";

test("cooperative chapter search preserves ranking, dedupe, fallback, snippets and limits", async () => {
  const chapters = [
    { title: "First", text: "alpha and beta" },
    { title: "Second", text: "alpha beta" + "x".repeat(300) + "alpha beta" },
    { title: "Third", text: "alpha something gamma" },
    { title: "Boundary", text: "x".repeat(32767) + "needle" + "x".repeat(33000) + "needle" },
  ];
  for (const queries of [
    ["alpha beta"],
    ["alpha beta", "alpha"],
    ["alpha beta gamma delta"],
    ["needle"],
    [""],
    ["missing"],
  ]) {
    for (const limit of [0, 1, 16]) {
      expect(await searchChaptersAsync(chapters, queries, limit)).toEqual(searchChapters(chapters, queries, limit));
    }
  }
  expect((await searchChaptersAsync(chapters, ["alpha beta"])).map((hit) => [hit.chapterIndex, hit.match])).toEqual([
    [1, "exact"],
    [1, "exact"],
  ]);
  expect((await searchChaptersAsync(chapters, ["needle"])).map((hit) => hit.offset)).toEqual([32767, 65773]);
  expect(await searchChaptersAsync([chapters[0]], ["alpha beta"])).toMatchObject([{ match: "partial", offset: 0 }]);
});

test("timer cancellation interrupts a no-match chapter before later chapters are accessed", async () => {
  let time = 0;
  const clock = spyOn(performance, "now").mockImplementation(() => (time += 1));
  const controller = new AbortController();
  let reads = 0,
    firstReads = 0;
  const text = "x".repeat(1000000);
  const chapters: ChapterLike[] = [
    {
      get text() {
        firstReads++;
        return text;
      },
    },
    {
      get text() {
        reads++;
        return "needle";
      },
    },
  ];
  const timer = setTimeout(() => controller.abort(), 0);
  try {
    await expect(searchChaptersAsync(chapters, ["needle"], 16, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(reads).toBe(0);
    expect(firstReads).toBeGreaterThan(0);
    expect(await searchChaptersAsync([{ text: "needle" }], ["needle"])).toHaveLength(1);
  } finally {
    clearTimeout(timer);
    clock.mockRestore();
  }
});

test("pre-cancelled chapter search never inspects input", async () => {
  const chapters: ChapterLike[] = [
    {
      get text(): string {
        throw new Error("must not read");
      },
    },
  ];
  await expect(searchChaptersAsync(chapters, ["needle"], 16, AbortSignal.abort())).rejects.toMatchObject({
    name: "AbortError",
  });
});

describe("a search of past conversation turns", () => {
  const turns = [
    { id: "ivan", content: "Ivan rejects the harmony of the world" },
    { id: "alyosha", content: "Alyosha listens in silence" },
    { id: "quote", content: "What about this?", attachments: [{ text: "the harmony of the monastery" }] },
  ];
  const found = (queries: string[], limit?: number) =>
    searchTurnRecords(turns, queries, limit).map((turn) => `${turn.id}:${turn.match}`);

  test("finds the words as written, in the turn or in what was attached to it", () => {
    expect(found(["harmony of the"])).toEqual(["ivan:exact", "quote:exact"]);
    expect(found(["  silence "])).toEqual(["alyosha:exact"]);
    expect(found(["Dmitri"])).toEqual([]);
    expect(found(["", "  "])).toEqual([]);
  });

  test("falls back to every word of a short question, wherever each one stands", () => {
    expect(found(["harmony, Ivan"])).toEqual(["ivan:partial"]);
    expect(found(["Ivan, silence"])).toEqual([]);
    expect(found(["Ivan world Dmitri"])).toEqual([]);
    // One word has nothing to fall back to.
    expect(found(["Zosima"])).toEqual([]);
  });

  test("a question of four words or more needs half of them", () => {
    expect(found(["harmony Ivan Dmitri Grushenka"])).toEqual(["ivan:partial"]);
    expect(found(["harmony Zosima Dmitri Grushenka"])).toEqual([]);
    expect(found(["harmony Ivan Dmitri Grushenka Zosima"])).toEqual([]);
    expect(found(["harmony Ivan world Grushenka Zosima"])).toEqual(["ivan:partial"]);
  });

  test("finds words in capitals or not; asked for with capitals, as written comes first", () => {
    expect(found(["Harmony OF"])).toEqual(["ivan:exact", "quote:exact"]);
    expect(found(["ivan, WORLD"])).toEqual(["ivan:partial"]);
    const talks = ["She said it again", "the us in us", "I don’t know the US", "THE US"].map((content) => ({
      content,
    }));
    const said = (query: string) => searchTurnRecords(talks, [query]).map((turn) => turn.content);
    expect(said("US")).toEqual(["I don’t know the US", "THE US", "the us in us"]);
    expect(said("the us")).toEqual(["the us in us", "I don’t know the US", "THE US"]);
    expect(said("AI")).toEqual([]);
    expect(said("don't")).toEqual(["I don’t know the US"]);
  });

  test("lists a turn once, exact matches first, up to the limit", () => {
    expect(found(["harmony, Ivan", "silence", "listens"])).toEqual(["alyosha:exact", "ivan:partial"]);
    expect(found(["harmony", "Ivan"])).toEqual(["ivan:exact", "quote:exact"]);
    expect(found(["harmony", "silence"], 2)).toEqual(["ivan:exact", "quote:exact"]);
    const many = Array.from({ length: 11 }, (_, index) => ({ content: `note ${index}` }));
    expect(searchTurnRecords(many, ["note"])).toHaveLength(10);
  });
});

// The cases the native search (crates/store book_text_search.rs) is held to as well.
describe("shared search vectors", () => {
  for (const vector of vectors as {
    name: string;
    chapters: { title?: string; text: string }[];
    queries: string[];
    limit: number;
    through?: number;
    expected: unknown;
  }[])
    test(vector.name, () => {
      const chapters = vector.through === undefined ? vector.chapters : vector.chapters.slice(0, vector.through + 1);
      expect(searchChapters(chapters, vector.queries, vector.limit)).toEqual(vector.expected as never);
    });
});

describe("the words around a hit", () => {
  const hit = (text: string, query = "needle") => searchChapters([{ text }], [query])[0]!;

  test("are 160 characters on each side, with an ellipsis only where text was left out", () => {
    expect(hit(`${"a".repeat(160)}needle${"b".repeat(160)}`).snippet).toBe(
      `${"a".repeat(160)}needle${"b".repeat(160)}`,
    );
    expect(hit(`${"a".repeat(161)}needle${"b".repeat(161)}`).snippet).toBe(
      `…${"a".repeat(160)}needle${"b".repeat(160)}…`,
    );
    expect(hit("needle").snippet).toBe("needle");
  });

  test("never begin or end with half a character", () => {
    // One odd character next to the match puts both cuts between two halves.
    const around = "😀".repeat(200);
    const { snippet } = hit(`${around}xneedlex${around}`);
    expect(snippet).toBe(`…${"😀".repeat(80)}xneedlex${"😀".repeat(80)}…`);
    for (const pair of ["\u{10000}", "\u{10ffff}"])
      expect(hit(`${pair.repeat(200)}xneedlex${pair.repeat(200)}`).snippet).toBe(
        `…${pair.repeat(80)}xneedlex${pair.repeat(80)}…`,
      );
  });
});

describe("where a chapter search stops", () => {
  const offsets = (text: string, queries: string[], limit?: number) =>
    searchChapters([{ text }], queries, limit).map((found) => found.offset);

  test("at three places a chapter, no two in the same 200 characters", () => {
    const spaced = (gap: number, count: number) => Array.from({ length: count }, () => "x".padEnd(gap, ".")).join("");
    expect(offsets(spaced(200, 5), ["x"])).toEqual([0, 200, 400]);
    // The places are counted before the near ones are dropped.
    expect(offsets(spaced(100, 5), ["x"])).toEqual([0, 200]);
    expect(offsets(spaced(199, 2), ["x"])).toEqual([0]);
    // The next search starts after the match, not inside it.
    expect(offsets(`${"a".repeat(400)}`, ["aa"])).toEqual([0]);
  });

  test("at 16 hits unless asked for another number", async () => {
    const chapters = Array.from({ length: 20 }, () => ({ text: "needle" }));
    expect(searchChapters(chapters, ["needle"])).toHaveLength(16);
    expect(await searchChaptersAsync(chapters, ["needle"])).toHaveLength(16);
    expect(searchChapters(chapters, ["needle"], 17)).toHaveLength(17);
  });

  test("at the very end of the text", () => {
    expect(offsets("x".repeat(32768 - 6) + "needle", ["needle"])).toEqual([32762]);
    expect(offsets("x".repeat(32768 - 5) + "needle", ["needle"])).toEqual([32763]);
    expect(offsets("needl", ["needle"])).toEqual([]);
  });
});

test("a chapter without the phrase is found by its words, all of three or half of four", () => {
  const match = (query: string) => searchChapters([{ text: "Ivan spoke of harmony and of the world" }], [query]).length;
  expect(match("harmony Ivan world")).toBe(1);
  expect(match("harmony Ivan Dmitri")).toBe(0);
  expect(match("harmony Ivan Dmitri Zosima")).toBe(1);
  expect(match("harmony Zosima Dmitri Grushenka")).toBe(0);
  expect(match("harmony Ivan Dmitri Zosima Grushenka")).toBe(0);
  // One word, or words of a single letter, have nothing to fall back to.
  expect(match("Zosima")).toBe(0);
  expect(match("harmony x")).toBe(0);
});

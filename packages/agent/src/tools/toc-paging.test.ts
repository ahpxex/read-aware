import { expect, test } from "bun:test";
import type { BookTocEntry, Id } from "@read-aware/core";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildBookTextTools } from "./book-text-tools";

const BOOK = "collected-works" as Id;
/**
 * These tests page through 50,000 entries, rebuilding the contents on every
 * call as the tool does. That takes well under a second here, but the CI job
 * runs every package's tests at once on a few vCPUs and has taken it past
 * bun's default 5 s. They test what the pages hold, not how fast they come.
 */
const LARGE_TOC_TIMEOUT_MS = 30_000;

function getToc(chapterCount: number) {
  const { deps } = createInMemoryDeps({
    books: [{ id: BOOK, title: "Collected Works", status: "reading" }],
    chapters: {
      [BOOK]: Array.from({ length: chapterCount }, (_, index) => ({
        title: `第${index + 1}卷 › 第${index + 1}篇 书信`,
        text: `正文${index}。`,
      })),
    },
  });
  const location = (ordinal: number) => ({
    bookId: BOOK,
    contentVersion: "sha256:test",
    href: `s${ordinal}.xhtml`,
  });
  const volume = (volumeIndex: number, size: number): BookTocEntry => ({
    id: `v${volumeIndex}`,
    label: `第${volumeIndex + 1}卷`,
    ordinal: volumeIndex * (size + 1),
    sectionIndex: null,
    location: null,
    children: Array.from({ length: size }, (_, index) => ({
      id: `v${volumeIndex}-${index}`,
      label: `Ｌｅｔｔｅｒ  ${volumeIndex}-${index}`,
      ordinal: volumeIndex * (size + 1) + index + 1,
      sectionIndex: index,
      location: location(index),
      children: [],
    })),
  });
  deps.bookText.getNavigationToc = async () => ({
    bookId: BOOK,
    contentVersion: "sha256:test",
    entries: chapterCount > 100 ? Array.from({ length: 50 }, (_, index) => volume(index, 1000)) : [volume(0, 3)],
  });
  const tool = buildBookTextTools({ kind: "book", bookId: BOOK }, deps).find((entry) => entry.name === "get_toc")!;
  return async (params: Record<string, unknown>) => {
    const result = await tool.execute("toc", params);
    const text = (result.content[0] as { text: string }).text;
    return { text, value: JSON.parse(text) };
  };
}

test("a short table of contents is returned whole, as before", async () => {
  const toc = getToc(3);
  const { value } = await toc({});
  expect(Array.isArray(value)).toBe(true);
  expect(value.map((entry: { chapterIndex: number }) => entry.chapterIndex)).toEqual([0, 1, 2]);
  const navigation = (await toc({ view: "navigation" })).value;
  expect(navigation.entries[0].children).toHaveLength(3);
});

test(
  "a table of contents of tens of thousands of chapters comes in bounded pages that cover it once",
  async () => {
    const toc = getToc(50_000);
    const seen: number[] = [];
    let from: number | null = 0;
    let calls = 0;
    while (from !== null) {
      const { text, value } = await toc({ from });
      expect(text.length).toBeLessThan(30_000);
      expect(value.total).toBe(50_000);
      seen.push(...value.chapters.map((entry: { chapterIndex: number }) => entry.chapterIndex));
      from = value.next;
      calls++;
      if (calls > 1000) throw new Error("paging does not end");
    }
    expect(seen).toEqual(Array.from({ length: 50_000 }, (_, index) => index));
  },
  LARGE_TOC_TIMEOUT_MS,
);

test(
  "a title query finds a chapter without paging, ignoring width, case and spacing",
  async () => {
    const toc = getToc(50_000);
    const { value } = await toc({ titleQuery: "第12345篇" });
    expect(value.chapters).toEqual([
      expect.objectContaining({ chapterIndex: 12_344, title: "第12345卷 › 第12345篇 书信" }),
    ]);
    expect(value.next).toBeNull();
    const navigation = (await toc({ view: "navigation", titleQuery: "letter 7-999" })).value;
    expect(navigation.entries).toEqual([
      expect.objectContaining({
        label: "Ｌｅｔｔｅｒ  7-999",
        depth: 1,
        location: expect.objectContaining({ href: "s999.xhtml" }),
      }),
    ]);
  },
  LARGE_TOC_TIMEOUT_MS,
);

test(
  "a title query names a nested entry by its parts, in order, across its place in the contents",
  async () => {
    const toc = getToc(50_000);
    const chapters = (await toc({ titleQuery: "第12345卷  第12345篇" })).value.chapters;
    expect(chapters.map((entry: { chapterIndex: number }) => entry.chapterIndex)).toEqual([12_344]);
    // The parts in the other order name nothing.
    expect((await toc({ titleQuery: "第12345篇 第12345卷" })).value.chapters).toEqual([]);
    const navigation = (await toc({ view: "navigation", titleQuery: "第8卷 letter 7-999" })).value;
    expect(navigation.entries).toEqual([expect.objectContaining({ label: "Ｌｅｔｔｅｒ  7-999", depth: 1 })]);
    // An ancestor's label is matched, but the entry is listed without it.
    expect(navigation.entries[0].path).toBeUndefined();
    expect((await toc({ view: "navigation", titleQuery: "第9卷 letter 7-999" })).value.entries).toEqual([]);
  },
  LARGE_TOC_TIMEOUT_MS,
);

test(
  "a long navigation table of contents is paged flat in reading order with each entry's depth",
  async () => {
    const toc = getToc(50_000);
    const first = (await toc({ view: "navigation" })).value;
    expect(first.total).toBe(50 * 1001);
    // What opening a place asks for, which the whole contents has at its top.
    expect(first).toMatchObject({ bookId: BOOK, contentVersion: expect.any(String) });
    expect(first.entries[0]).toMatchObject({ label: "第1卷", depth: 0, location: null });
    expect(first.entries[1]).toMatchObject({ label: "Ｌｅｔｔｅｒ  0-0", depth: 1 });
    expect(first.entries[0].children).toBeUndefined();
    const second = (await toc({ view: "navigation", from: first.next })).value;
    expect(second.entries[0].ordinal).toBe(first.entries.at(-1).ordinal + 1);
    expect(second.note).toContain("open_book");
  },
  LARGE_TOC_TIMEOUT_MS,
);

/**
 * Every answer that comes in pages, walked to its end as a model walks it: each
 * thing is on exactly one page, text comes back letter for letter, and the walk
 * ends. A page that leaves something out reads as "there is no such thing",
 * which the reader then hears as a fact.
 *
 * Run longer with AGENT_PAGES_CASES=2000, and replay a reported failure with
 * AGENT_TOOL_SEED=<seed>.
 */
import { expect, test } from "bun:test";
import type { AnnotationItem, BookStats, Id } from "@read-aware/core";
import fc from "fast-check";
import { createInMemoryDeps, seedMemory, type InMemorySeed } from "../testing/fixtures";
import { createToolWorld, FILE } from "../testing/tool-world";
import type { ThreadScope } from "../thread-scope";
import { buildAgentTools } from "./registry";

const numRuns = Number(process.env.AGENT_PAGES_CASES ?? 40);
const seed = process.env.AGENT_TOOL_SEED ? Number(process.env.AGENT_TOOL_SEED) : undefined;
const holds = (name: string, property: fc.IAsyncProperty<unknown>) =>
  test(name, () => fc.assert(property, { numRuns, ...(seed === undefined ? {} : { seed }) }));

const GLOBAL: ThreadScope = { kind: "global", threadId: "thread-here" };
type Args = Record<string, unknown>;
type Answer = Record<string, unknown>;
type Call = (args: Args) => Promise<Answer>;

function toolOf(
  name: string,
  library: InMemorySeed,
  change?: (deps: ReturnType<typeof createInMemoryDeps>["deps"]) => void,
): Call {
  const { deps } = createInMemoryDeps(library);
  change?.(deps);
  const tool = buildAgentTools(GLOBAL, deps).find((candidate) => candidate.name === name)!;
  return async (args) => {
    const { content } = await tool.execute("call", args);
    return JSON.parse((content[0] as { text: string }).text) as Answer;
  };
}

/** Every page, from the first to the one that names no next. */
async function walk(call: Call, args: Args, next: (answer: Answer) => Args | null, atMost: number): Promise<Answer[]> {
  const pages: Answer[] = [];
  for (let more: Args | null = {}; more; more = next(pages[pages.length - 1]!)) {
    // One more than the things there are: a page holds at least one, or is the only page.
    expect(pages.length).toBeLessThanOrEqual(atMost);
    pages.push(await call({ ...args, ...more }));
  }
  return pages;
}
const byOffset = ({ nextOffset }: Answer) =>
  nextOffset === null || nextOffset === undefined ? null : { offset: nextOffset };
const rows = <T>(pages: Answer[], key: string) => pages.flatMap((page) => page[key] as T[]);

/** Words of any writing, lengths a page cannot hold many of, and letters of two halves. */
const words = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 30 }).filter((text) => text.trim() !== ""),
  },
  { weight: 1, arbitrary: fc.constantFrom("🌊".repeat(900), "海".repeat(2_000), "👩‍👩‍👧‍👦", '"\\'.repeat(600)) },
);
const many = (maxLength = 250) => fc.array(words, { maxLength, size: "max" });
const limit = fc.option(fc.integer({ min: 1, max: 100 }), { nil: undefined });
const withLimit = (value: number | undefined) => (value === undefined ? {} : { limit: value });
const at = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString();
const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}-${index}` as Id);

holds(
  "list_books: every book once, in any order, by any filter",
  fc.asyncProperty(
    many(),
    limit,
    fc.constantFrom(undefined, "recent", "added", "title", "author", "progress", "size", "rating"),
    fc.constantFrom(undefined, true),
    async (titles, perPage, sort, starred) => {
      const books = titles.map((title, index) => ({
        id: `book-${index}` as Id,
        title,
        starred: index % 3 === 0,
        tags: index % 5 ? [] : [title.slice(0, 20)],
        addedAt: at(index % 7),
      }));
      const expected = books.filter((book) => !starred || book.starred).map((book) => String(book.id));
      const args = { ...withLimit(perPage), ...(sort ? { sort } : {}), ...(starred ? { starred } : {}) };
      const pages = await walk(toolOf("list_books", { books }), args, byOffset, expected.length + 1);
      expect(
        rows<{ id: string }>(pages, "books")
          .map((book) => book.id)
          .sort(),
      ).toEqual(expected.sort());
      for (const page of pages) expect(page.total).toBe(expected.length);
    },
  ),
);

holds(
  "list_collections: every collection once",
  fc.asyncProperty(many(), async (names) => {
    const collections = names.map((name, index) => ({ id: `collection-${index}` as Id, name, createdAt: at(index) }));
    const pages = await walk(toolOf("list_collections", { collections }), {}, byOffset, names.length + 1);
    expect(
      rows<{ id: string }>(pages, "collections")
        .map(({ id }) => id)
        .sort(),
    ).toEqual(ids("collection", names.length).map(String).sort());
  }),
);

holds(
  "manage_tags: every tag once",
  fc.asyncProperty(fc.nat({ max: 3_000 }), async (count) => {
    const tags = Array.from({ length: count }, (_, index) => `标签 ${index} ${"長".repeat(index % 40)}`);
    const books = [{ id: "book" as Id, title: "Book", tags }];
    const pages = await walk(toolOf("manage_tags", { books }), { action: "list" }, byOffset, count + 1);
    expect(
      rows<{ name: string }>(pages, "tags")
        .map(({ name }) => name)
        .sort(),
    ).toEqual(tags.sort());
  }),
);

holds(
  "get_toc: every chapter once",
  fc.asyncProperty(many(), fc.constantFrom("chapters", "navigation"), async (titles, view) => {
    const library = {
      books: [{ id: "book" as Id, title: "Book" }],
      chapters: { book: titles.map((title) => ({ title, text: "Words." })) },
    };
    const pages = await walk(
      toolOf("get_toc", library),
      { bookId: "book", view },
      ({ next }) => (typeof next === "number" ? { from: next } : null),
      titles.length + 1,
    );
    // A short list of chapters is the whole answer; anything longer is under its name, with where to go on.
    const listed = pages.flatMap((page) =>
      view === "navigation"
        ? (page.entries as { label: string }[]).map(({ label }) => label)
        : ((Array.isArray(page) ? page : page.chapters) as { title: string }[]).map(({ title }) => title),
    );
    expect(listed).toEqual(titles);
  }),
);

holds(
  "query_reading_stats: every book that was read, once",
  fc.asyncProperty(fc.nat({ max: 300 }), limit, async (count, perPage) => {
    const books = ids("book", count).map((id) => ({ id, title: `Book ${id}` }));
    const bookStats = books.map(
      ({ id }, index): BookStats => ({
        bookId: id,
        status: "reading",
        progressPercent: index % 100,
        totalMs: (index + 1) * 60_000,
        firstReadAt: at(index),
        lastReadAt: at(index),
        daily: {},
      }),
    );
    const call = toolOf("query_reading_stats", { books, bookStats });
    const pages = await walk(
      (request) => call({ request }),
      { operation: "overview", ...withLimit(perPage) },
      byOffset,
      count + 1,
    );
    expect(
      rows<{ bookId: string }>(pages, "books")
        .map(({ bookId }) => bookId)
        .sort(),
    ).toEqual(books.map(({ id }) => String(id)).sort());
  }),
);

holds(
  "query_conversation: every conversation once, the latest first",
  fc.asyncProperty(many(), async (titles) => {
    const threads = titles.map((title, index) => ({ id: `thread-${index}`, title, updatedAt: at((index * 37) % 101) }));
    const call = toolOf("query_conversation", {}, (deps) => {
      deps.conversationControl.listThreads = async () => threads;
    });
    const pages = await walk((request) => call({ request }), { operation: "threads" }, byOffset, titles.length + 1);
    const listed = rows<{ id: string; updatedAt: string }>(pages, "threads");
    expect(listed.map(({ id }) => id).sort()).toEqual(threads.map(({ id }) => id).sort());
    const times = listed.map(({ updatedAt }) => updatedAt);
    expect(times).toEqual([...times].sort().reverse());
  }),
);

holds(
  "search_memory: every memory once",
  fc.asyncProperty(many(150), limit, async (contents, perPage) => {
    const memories = contents.map((content, index) => seedMemory({ id: `memory-${index}`, scope: "user", content }));
    const pages = await walk(
      toolOf("search_memory", { memories }),
      withLimit(perPage),
      (page) => (page.nextOffset === null ? null : { offset: page.nextOffset, expectedRevision: page.revision }),
      contents.length + 1,
    );
    expect(
      rows<{ id: string }>(pages, "items")
        .map(({ id }) => id)
        .sort(),
    ).toEqual(memories.map(({ id }) => String(id)).sort());
  }),
);

holds(
  "get_annotations: every mark once, newest first",
  fc.asyncProperty(many(150), limit, async (bodies, perPage) => {
    const annotations = bodies.map(
      (body, index): AnnotationItem => ({
        kind: "note",
        id: `note-${index}` as Id,
        bookId: "book" as Id,
        body,
        // Several of one moment: an import, or two devices.
        createdAt: at(index % 9),
        updatedAt: at(index % 9),
      }),
    );
    const pages = await walk(
      toolOf("get_annotations", { books: [{ id: "book" as Id, title: "Book" }], annotations }),
      withLimit(perPage),
      ({ nextCursor }) => (nextCursor ? { cursor: nextCursor } : null),
      bodies.length + 1,
    );
    const listed = rows<{ id: string; createdAt: string }>(pages, "items");
    expect(listed.map(({ id }) => id).sort()).toEqual(annotations.map(({ id }) => String(id)).sort());
    const times = listed.map(({ createdAt }) => createdAt);
    expect(times).toEqual([...times].sort().reverse());
  }),
);

/** Text as long as several pages, of sentences and paragraphs in any writing. */
const prose = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        "The boats left. ",
        "她数了数船。",
        "「谁？」",
        "\n",
        "🌊 ",
        "Mr. Vale said no. ",
        "ไม่มีใครรู้ ",
        "𠮷野家。",
      ),
      fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 }),
    ),
    { minLength: 1, maxLength: 60 },
  )
  .chain((pieces) => fc.integer({ min: 1, max: 120 }).map((times) => pieces.join("").repeat(times)));

holds(
  "get_user_profile: the profile letter for letter",
  fc.asyncProperty(
    prose.map((text) => text.slice(0, 40_000).replace(/[\p{Surrogate}\0]/gu, "")),
    fc.option(fc.integer({ min: 2, max: 16_000 }), { nil: undefined }),
    async (profile, perPage) => {
      const pages = await walk(
        toolOf("get_user_profile", { profile }),
        withLimit(perPage),
        (page) => (page.nextOffset === null ? null : { offset: page.nextOffset, expectedRevision: page.revision }),
        profile.length + 1,
      );
      expect(pages.map(({ text }) => text).join("")).toBe(profile);
    },
  ),
);

holds(
  "read_chapter: the chapter from its first word to its last",
  fc.asyncProperty(prose, async (text) => {
    fc.pre(text.trim() !== "");
    const library = { books: [{ id: "book" as Id, title: "Book" }], chapters: { book: [{ title: "One", text }] } };
    const pages = await walk(
      toolOf("read_chapter", library),
      { bookId: "book", chapterIndex: 0 },
      ({ next }) => next as Args | null,
      text.length + 1,
    );
    let reached = 0;
    for (const { coverage } of pages as { coverage: { start: number; end: number; totalChars: number } }[]) {
      // Nothing but the white space between two pages may lie between them.
      expect(text.slice(reached, coverage.start).trim()).toBe("");
      expect(coverage.end).toBeGreaterThan(coverage.start);
      reached = coverage.end;
    }
    expect(text.slice(reached).trim()).toBe("");
    const written = (value: string) => value.replace(/\s/gu, "");
    const read = pages.map((page) => (page.text as string).replace(/^\[\d+(, from sentence \d+)?\] ?/gmu, "")).join("");
    expect(written(read)).toBe(written(text));
  }),
);

/** The text in an encoding a file of it may have; `TextEncoder` writes only the first. */
const ENCODINGS: Record<string, (text: string) => Uint8Array> = {
  "utf-8": (text) => new TextEncoder().encode(text),
  "utf-8 with a mark": (text) => new TextEncoder().encode(`\ufeff${text}`),
  "utf-16le": (text) => new Uint8Array(Buffer.from(`\ufeff${text}`, "utf16le")),
  "utf-16be": (text) => new Uint8Array(Buffer.from(`\ufeff${text}`, "utf16le").swap16()),
};
const plain = prose.map((text) => text.replace(/[\p{Cc}\p{Surrogate}\ufeff]/gu, (char) => (char === "\n" ? char : "")));

holds(
  "read_file: the file letter for letter, whichever Unicode it is written in",
  fc.asyncProperty(plain, fc.constantFrom(...Object.keys(ENCODINGS)), async (text, encoding) => {
    const world = createToolWorld("global", { file: ENCODINGS[encoding]!(text) });
    const tool = buildAgentTools(world.scope, world.deps).find(({ name }) => name === "read_file")!;
    const call: Call = async (args) =>
      JSON.parse(((await tool.execute("call", args)).content[0] as { text: string }).text) as Answer;
    const pages = await walk(call, { id: FILE }, byOffset, text.length + 2);
    expect(pages.map((page) => page.text).join("")).toBe(text);
    expect(pages.map(({ eof }) => eof)).toEqual(pages.map((_, index) => index === pages.length - 1));
  }),
);

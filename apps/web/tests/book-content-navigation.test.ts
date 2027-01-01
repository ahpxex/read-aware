import { expect, spyOn, test } from "bun:test";
import type { Book } from "@foliate/book";
import { contentCFI, plainSearchIndex, resolveTextQuote, searchContentSection } from "@foliate/content-navigation";
import { createMemoryBookTextStorage, type SearchCandidatesInput } from "@/features/library/lib/book-text-storage";
import * as CFI from "@foliate/epubcfi";
import { navigationToc, searchLocationsInBook } from "@/features/library/lib/book-location-search";
import { virtualContentVersion } from "@/features/library/lib/content-version";
import { CONTENT_QUERY_MAX_CHARS, CONTENT_QUERY_MAX_SOURCE_BYTES } from "@foliate/content-budget";
import { withDom } from "./helpers/foliate-dom";

const pdfBook = (...texts: Array<string | null>): Book => ({
  sections: texts.map((text, index) => ({
    id: `section-${index}`,
    size: text?.length ?? 0,
    load: () => "",
    ...(text === null ? {} : { getText: async () => text }),
  })),
  resolveHref: (href) => {
    const index = texts.findIndex((_, i) => href === `section-${i}`);
    return index < 0 ? undefined : { index };
  },
});
const search = (book: Book, input: Partial<Parameters<typeof searchLocationsInBook>[2]> = {}, signal?: AbortSignal) =>
  searchLocationsInBook(
    book,
    "revision-1",
    { bookId: "book", query: "needle", ...input },
    searchContentSection,
    signal,
  );

test("precise DOM search returns ranges across inline nodes and does not mutate the document", () =>
  withDom(async () => {
    document.body.innerHTML = "<p>before Nee<em>dle</em> after needlework</p><script>needle</script>";
    const original = document.body.innerHTML;
    const book: Book = { sections: [{ id: "one", size: 100, load: () => "", createDocument: () => document }] };
    const result = await search(book, { wholeWords: true });
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0].excerpt.match).toBe("Needle");
    const parts = CFI.parse(result.hits[0].location.cfi!);
    (Array.isArray(parts) ? parts : parts.parent).shift();
    const range = CFI.toRange(document, parts);
    expect(range.toString()).toBe("Needle");
    expect(document.body.innerHTML).toBe(original);
    expect((await search(book, { wholeWords: true, matchCase: true })).hits).toHaveLength(0);
  }));

test("a DOM hit carries the whole text of a short block it is in, and none in running text", () =>
  withDom(async () => {
    const running = `A needle ${"in a long paragraph of running text. ".repeat(8)}`;
    document.body.innerHTML = [
      '<h2 class="title"><span>Chapter 3</span>\n  The <em>Needle</em></h2>',
      '<div class="toc"><a href="c3.xhtml">Chapter 3 The Needle</a></div>',
      `<p>${running}</p>`,
      "<div><p>needle one</p><p>needle two</p></div>",
      "<p>ends with nee</p><p>dle across blocks</p>",
    ].join("");
    const book: Book = { sections: [{ id: "one", size: 100, load: () => "", createDocument: () => document }] };
    const result = await search(book);
    expect(result.hits.map((hit) => hit.blockText)).toEqual([
      "Chapter 3 The Needle",
      "Chapter 3 The Needle",
      undefined,
      "needle one",
      "needle two",
      undefined,
    ]);
    // The excerpt alone holds the matched text node only.
    expect(result.hits[0].excerpt).toEqual({ pre: "", match: "Needle", post: "" });
    expect("blockText" in result.hits[2]).toBe(false);
  }));

test("a section past the content query budget is still searched, to its last hit", () =>
  withDom(async () => {
    const filler = "x".repeat(CONTENT_QUERY_MAX_CHARS);
    document.body.innerHTML = `<p>first needle</p><p>${filler}</p><p>last needle</p>`;
    const book: Book = {
      sections: [
        { id: "one", size: CONTENT_QUERY_MAX_SOURCE_BYTES + 1, load: () => "", createDocument: () => document },
      ],
    };
    const result = await search(book);
    expect(result.hits.map((hit) => hit.blockText)).toEqual(["first needle", "last needle"]);
    expect(result.textStatus).toBe("available");
  }));

test("a chapter that cannot be read is passed over, and the book is searched to its end", () =>
  withDom(async () => {
    document.body.innerHTML = "<p>a needle</p>";
    const damaged = async () => {
      throw Object.assign(new Error("Entry is unreadable"), { code: "book/parse-failed" });
    };
    const section = { id: "one", size: 100, load: () => "", createDocument: () => document };
    const result = await search({ sections: [section, { ...section, createDocument: damaged }, section] });
    expect(result.hits.map((hit) => hit.sectionIndex)).toEqual([0, 2]);
    expect(result).toMatchObject({ scannedSections: 3, nextCursor: null, textStatus: "available" });
    // What may be there the next time is no reason to say that nothing was found.
    const unreached = async () => {
      throw new Error("The file is not on this device yet");
    };
    expect(search({ sections: [section, { ...section, createDocument: unreached }] })).rejects.toThrow("not on this");
  }));

test("PDF text hits carry no block text", async () => {
  const result = await search(pdfBook("needle"));
  expect(result.hits).toHaveLength(1);
  expect("blockText" in result.hits[0]).toBe(false);
});

test("PDF extraction uses a versioned page location plus disambiguating text quote", async () => {
  const result = await search(pdfBook("first needle here; second needle there"), { limit: 1 });
  expect(result.hits[0].location).toMatchObject({
    bookId: "book",
    contentVersion: "revision-1",
    cfi: contentCFI(pdfBook(""), 0),
    textQuote: { exact: "needle", prefix: "first ", suffix: " here; second needle there" },
  });
  expect(result.nextCursor).not.toBeNull();
});

test("PDF quotes resolve across text-layer whitespace, preserving UTF-16 range offsets", () =>
  withDom(() => {
    document.body.innerHTML =
      '<p>needle outside</p><div class="textLayer"><span>first </span><span>nee</span><span>dle here; </span><span>second needle there</span></div>';
    const range = resolveTextQuote(document, { exact: "nee dle", prefix: "first", suffix: "here; second" });
    expect(range.toString()).toBe("needle");
    expect(() => resolveTextQuote(document, { exact: "needle" })).toThrow("ambiguous");
    expect(() => resolveTextQuote(document, { exact: "missing" })).toThrow("no longer resolves");
    document.querySelector(".textLayer")!.innerHTML = "<span>A\u{1F600}</span><span>B</span>";
    expect(resolveTextQuote(document, { exact: "\u{1F600}B" }).toString()).toBe("\u{1F600}B");
  }));

test("pagination neither skips nor duplicates hits within and across sections", async () => {
  const book = pdfBook("needle needle needle", "none", "needle needle");
  const hits = [];
  let cursor: string | undefined;
  do {
    const page = await search(book, { limit: 2, cursor });
    hits.push(...page.hits.map((hit) => hit.id));
    cursor = page.nextCursor ?? undefined;
    expect(page.textStatus).toBe("available");
  } while (cursor);
  expect(hits).toEqual(["0:0", "0:1", "0:2", "2:0", "2:1"]);
});

test("a bounded empty batch is not evidence of a textless book", async () => {
  const book = pdfBook(...Array<string>(32).fill(""), "needle");
  const first = await search(book);
  expect(first).toMatchObject({ hits: [], textStatus: "partial", scannedSections: 32, totalSections: 33 });
  const last = await search(book, { cursor: first.nextCursor! });
  expect(last).toMatchObject({ textStatus: "available", nextCursor: null, scannedSections: 33 });
  expect(last.hits).toHaveLength(1);
});

test("cursor state does not invent text in unsupported or empty sections", async () => {
  for (const [value, status] of [
    [null, "unsupported"],
    ["", "textless"],
  ] as const) {
    const book = pdfBook(...Array(33).fill(value));
    const first = await search(book);
    const last = await search(book, { cursor: first.nextCursor! });
    expect(last.textStatus).toBe(status);
  }
  expect((await search(pdfBook(null, ""))).textStatus).toBe("partial");
  expect((await search(pdfBook("needle"), { hrefs: [] })).textStatus).toBe("unsearched");
});

test("continuations are bound to query, actor-selected scope, book and revision", async () => {
  const book = pdfBook("needle needle", "needle");
  const first = await search(book, { limit: 1 });
  for (const change of [
    { query: "other" },
    { bookId: "other" },
    { matchCase: true },
    { wholeWords: true },
    { hrefs: ["section-0"] },
  ]) {
    await expect(search(book, { cursor: first.nextCursor!, ...change })).rejects.toMatchObject({
      code: "library/invalid-cursor",
    });
  }
  await expect(
    searchLocationsInBook(
      book,
      "revision-2",
      { bookId: "book", query: "needle", cursor: first.nextCursor! },
      searchContentSection,
    ),
  ).rejects.toMatchObject({ code: "reader/stale-location" });
  await expect(search(book, { contentVersion: "old" })).rejects.toMatchObject({ code: "reader/stale-location" });
});

test("malformed requests are rejected before any section is read", async () => {
  let reads = 0;
  const book = pdfBook("needle");
  book.sections[0].getText = async () => {
    reads++;
    return "needle";
  };
  for (const input of [
    { limit: 0 },
    { limit: 51 },
    { query: " " },
    { query: "x".repeat(501) },
    { cursor: "!" },
    { cursor: btoa("null") },
  ]) {
    await expect(search(book, input)).rejects.toBeDefined();
  }
  expect(reads).toBe(0);
});

test("abort after asynchronous content extraction rejects rather than returning an empty success", async () => {
  const controller = new AbortController();
  const book = pdfBook("needle");
  book.sections[0].getText = async () => {
    controller.abort();
    return "needle";
  };
  await expect(search(book, {}, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});

test("shared location search cancels inside DOM and PDF scans without visiting the next section", () =>
  withDom(async () => {
    let time = 0;
    const clock = spyOn(performance, "now").mockImplementation(() => (time += 9));
    try {
      for (const dom of [false, true]) {
        document.body.textContent = "x".repeat(8192);
        const book = pdfBook(document.body.textContent, "needle");
        if (dom) book.sections[0].createDocument = () => document;
        let nextReads = 0;
        book.sections[1].getText = async () => {
          nextReads++;
          return "needle";
        };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 0);
        try {
          await expect(search(book, {}, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
          expect(nextReads).toBe(0);
        } finally {
          clearTimeout(timer);
        }
      }
    } finally {
      clock.mockRestore();
    }
  }));

test("TOC hierarchy preserves non-navigable headings and does not pretend ordinals are printed numbers", async () => {
  const book = pdfBook("one", "two");
  book.toc = [
    {
      label: "Part One",
      href: null,
      subitems: [
        { label: "Chapter 12", href: "section-0" },
        { label: "Missing", href: "missing" },
      ],
    },
    { label: "Chapter 20", href: "section-1" },
  ];
  const toc = await navigationToc(book, "book", "v1");
  expect(toc.entries[0]).toMatchObject({ ordinal: 1, location: null });
  expect(toc.entries[0].children[0]).toMatchObject({
    ordinal: 2,
    label: "Chapter 12",
    location: { href: "section-0", contentVersion: "v1" },
  });
  expect(toc.entries[0].children[1].location).toBeNull();
  expect(toc.entries[1].ordinal).toBe(4);
});

test("virtual content revisions change with text and order, not incidental object key ordering", async () => {
  const content = {
    title: "Book",
    sections: [
      { title: "One", html: "<p>one</p>" },
      { title: "Two", html: "<p>two</p>" },
    ],
  };
  const version = await virtualContentVersion(content);
  expect(await virtualContentVersion({ sections: content.sections, title: "Book" })).toBe(version);
  expect(await virtualContentVersion({ ...content, sections: [...content.sections].reverse() })).not.toBe(version);
  expect(await virtualContentVersion({ ...content, sections: [{ ...content.sections[0], html: "changed" }] })).not.toBe(
    version,
  );
});

test("stored search indexes skip the sections that lack the query and find the same hits", async () => {
  const texts = Array.from({ length: 90 }, (_, index) =>
    index % 9 === 4 ? "" : index % 13 === 7 ? `section ${index} has the NEEDLE` : `section ${index} plain text`,
  );
  const reads = new Map<number, number>();
  const book: Book = {
    ...pdfBook(...texts),
    sections: texts.map((text, index) => ({
      id: `section-${index}`,
      size: text.length,
      load: () => "",
      getText: async () => {
        reads.set(index, (reads.get(index) ?? 0) + 1);
        return text;
      },
    })),
  };
  // Indexes for every section but a few, as an extraction still under way leaves them.
  const memory = createMemoryBookTextStorage();
  const sections = texts.map((_, index) => index);
  const { run } = await memory.begin("book", {
    contentVersion: "revision-1",
    sectionCount: texts.length,
    required: sections,
    reset: false,
  });
  for (const [index, text] of texts.entries()) {
    if (index % 17 === 5) continue;
    await memory.putPieces("book", run.generation, [
      {
        sectionIndex: index,
        text,
        cuts: { starts: [], anchors: [] },
        layout: { blocks: [] },
        searchIndex: await plainSearchIndex(text),
      },
    ]);
  }
  const indexes = {
    locales: await memory.foldLocales("book", run.generation),
    candidates: (input: SearchCandidatesInput, signal?: AbortSignal) =>
      memory.searchCandidates("book", run.generation, input, signal),
  };
  const all = async (input: Partial<Parameters<typeof searchLocationsInBook>[2]>, skips: typeof indexes | null) => {
    reads.clear();
    const hits: string[] = [];
    let cursor: string | undefined;
    let page;
    do {
      page = await searchLocationsInBook(
        book,
        "revision-1",
        { bookId: "book", query: "needle", limit: 3, ...input, cursor },
        searchContentSection,
        undefined,
        { indexes: skips },
      );
      hits.push(...page.hits.map((hit) => hit.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return { hits, textStatus: page.textStatus, read: [...reads.keys()].sort((a, b) => a - b) };
  };
  const scoped = Array.from({ length: 30 }, (_, i) => `section-${i * 3 + 1}`);
  for (const input of [
    {},
    { matchCase: true },
    { query: "NEEDLE", matchCase: true },
    { query: "absent words" },
    { query: "plain" },
    { hrefs: scoped },
  ]) {
    const plain = await all(input, null);
    const skipped = await all(input, indexes);
    expect({ input, hits: skipped.hits, textStatus: skipped.textStatus }).toEqual({
      input,
      hits: plain.hits,
      textStatus: plain.textStatus,
    });
    // Only sections that hold the query, or have no index, are read.
    for (const index of skipped.read)
      expect(
        index % 17 === 5 || texts[index]!.toLowerCase().includes(String(input.query ?? "needle").toLowerCase()),
      ).toBe(true);
  }
  expect((await all({ query: "absent words" }, indexes)).read).toEqual(sections.filter((index) => index % 17 === 5));
  // A failed lookup reads every section instead.
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const failing = { ...indexes, candidates: async () => Promise.reject(new Error("stale")) };
    expect(await all({}, failing)).toEqual(await all({}, null));
  } finally {
    warn.mockRestore();
  }
});

test("a host scope bounds the search past the caller's href limit, and matching case and whole words reads every section", async () => {
  const texts = Array.from({ length: 12_000 }, (_, index) => (index % 1000 === 7 ? "a needle here" : ""));
  const book: Book = {
    ...pdfBook(...texts),
    resolveHref: (href) => {
      const index = Number(href.slice("section-".length));
      return texts[index] === undefined ? undefined : { index };
    },
  };
  const fence = texts.slice(0, 11_000).map((_, index) => `section-${index}`);
  const looked: SearchCandidatesInput[] = [];
  const indexes = {
    locales: ["en"],
    candidates: async (input: SearchCandidatesInput) => {
      looked.push(input);
      return { sections: [], through: texts.length, textSeen: false };
    },
  };
  const all = async (input: Partial<Parameters<typeof searchLocationsInBook>[2]>, skips: typeof indexes | null) => {
    const hits: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await searchLocationsInBook(
        book,
        "revision-1",
        { bookId: "book", query: "needle", limit: 50, ...input, cursor },
        searchContentSection,
        undefined,
        { allowedHrefs: fence, indexes: skips },
      );
      hits.push(...page.hits.map((hit) => hit.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return hits;
  };
  // Every hit within the fence, none past it; the caller's hrefs narrow it further.
  expect(await all({}, null)).toEqual(Array.from({ length: 11 }, (_, i) => `${i * 1000 + 7}:0`));
  expect(await all({ hrefs: ["section-7", "section-11007"] }, null)).toEqual(["7:0"]);
  // The fence is the prefilter's scope.
  expect(await all({}, indexes)).toEqual([]);
  expect(looked[0]!.scope).toEqual([[0, 11_000]]);
  // Matching case and whole words does not consult the indexes.
  looked.length = 0;
  expect(await all({ matchCase: true, wholeWords: true }, indexes)).toHaveLength(11);
  expect(looked).toEqual([]);
}, 60_000);

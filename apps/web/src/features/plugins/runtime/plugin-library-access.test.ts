/**
 * `domains.library` as a plugin calls it, limited to one book and not: the
 * plugin's context, its grant and the library domain are the real ones, over a
 * book another plugin provides. What a limited plugin gets for its book is
 * held against what an unlimited one gets for the same call, and what it asks
 * of any other book must be refused with nothing written.
 */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { getDefaultStore } from "jotai";
import type { PluginBookAccess } from "@read-aware/plugin-types";
import { readingRuntime } from "@/domain/reading-runtime";
import { bindVirtualBook, findVirtualBookId, unbindVirtualBook } from "@/features/plugins/lib/virtual-books";
import { flushLocalKV } from "@/platform/local-store";
import type { EventRowWire } from "@/platform/domain-events";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import type { LibraryBookRow } from "@/features/library/lib/library-types";
import { BOOK_TEXT_COMMANDS, createBookTextIpc } from "@tests/helpers/book-text-ipc";
import { withDom } from "@tests/helpers/foliate-dom";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { installReadingEngine } from "@tests/helpers/reading-engine";
import { answerDeletion, pluginDeletionAtom } from "../state/deletion-consent";
import { buildPluginContext } from "./plugin-context";

const MINE = "mine";
const THEIRS = "theirs";
const outside = { code: "plugin/object-access-denied" };

let native: NativeShell;
/** The books the shell holds. */
let shelved: Map<string, LibraryBookRow>;
let events: EventRowWire[];
let removeEngine: () => void;
let stops: Array<() => Promise<unknown>>;
let silent: Array<{ mockRestore(): void }>;
/** While set, the books' provider has not answered yet. */
let loading: Promise<void> | undefined;

const addBook = (id: string, patch: Partial<LibraryBookRow> = {}) => void shelved.set(id, libraryBookRow(id, patch));

beforeEach(async () => {
  silent = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})];
  events = [];
  shelved = new Map();
  loading = undefined;
  native = installNativeShell()
    .answer("local_device_get", { deviceId: "device-test", lastHlcWallMs: null, lastHlcCounter: null })
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("library_get_book", ({ id }: { id: string }) => shelved.get(id) ?? null)
    .answer("library_load", () => [...shelved.values()])
    .answer("set_kv", null)
    .answer("delete_kv", null)
    .answer("commit_events", (sent: { events: EventRowWire[] }) => {
      events.push(...sent.events);
      return { appended: sent.events.length, applied: sent.events.length };
    });
  native
    .answer("get_blob_info", null)
    .answer("virtual_book_create", (sent: { bookId: string; events: EventRowWire[] }) => {
      events.push(...sent.events);
      const { title, author } = sent.events[0]!.payload as { title: string; author: string };
      addBook(sent.bookId, { title, author, format: "virtual", fileLocal: false });
      return { appended: sent.events.length, applied: sent.events.length };
    })
    .answer("library_get_book_metadata", ({ bookId }: { bookId: string }) => ({
      bookId,
      fields: [],
      tags: [],
      rating: null,
      extractedVersion: null,
    }))
    .answer("library_list_book_metadata", ({ bookIds }: { bookIds: string[] }) =>
      bookIds.map((bookId) => ({ bookId, fields: { publisher: "Harbour" } })),
    )
    .answer("library_release_book_files", null)
    // What a plugin's text requests came to is kept with its data.
    .answer("plugin_docs_get", null)
    .answer("plugin_docs_put", { wallMs: 0, counter: 0, deviceId: "device-test" });
  removeEngine = await installReadingEngine();
  const text = createBookTextIpc();
  for (const command of BOOK_TEXT_COMMANDS)
    native.answer(command, (args: Record<string, unknown>) => text(command, args));
  await seedLocalKV({});
  // The reader agrees to every removal; the question itself is PluginDeletionDialog's test.
  const store = getDefaultStore();
  const unwatch = store.sub(pluginDeletionAtom, () => {
    const question = store.get(pluginDeletionAtom);
    if (question) answerDeletion(question.id, true);
  });
  stops = [async () => unwatch()];
});
afterEach(async () => {
  for (const stop of stops.reverse()) await stop();
  readingRuntime.closed();
  removeEngine();
  for (const spy of silent) spy.mockRestore();
  native.restore();
});

function plugin(id: string, books: PluginBookAccess = { mode: "all" }) {
  const runtime = buildPluginContext(
    { id, name: id, version: "1", schemaVersion: 1, requires: {}, permissions: ["library:write", "reading:write"] },
    "1",
    [],
    books,
  );
  runtime.lifecycle.promote();
  stops.push(async () => {
    runtime.lifecycle.stop();
    await runtime.lifecycle.drainCleanups();
  });
  return runtime.context.domains.library!;
}
type Library = ReturnType<typeof plugin>;

/** Both books, each two parts with a link, a note and a picture. */
function shelf() {
  const feeds = buildPluginContext(
    { id: "feeds", name: "Feeds", version: "1", schemaVersion: 1, requires: {}, permissions: ["library:write"] },
    "1",
    [],
  );
  feeds.lifecycle.promote();
  stops.push(async () => {
    feeds.lifecycle.stop();
    await feeds.lifecycle.drainCleanups();
  });
  feeds.context.contributions.contentProviders.register({
    id: "feed",
    load: async () => {
      await loading;
      return {
        sections: [1, 2].map((n) => ({
          id: `part${n}`,
          title: `Part ${n}`,
          html: `<p>The lighthouse of part ${n} stood on enough rock to be worth a chapter of its own.</p>
          <p><a href="https://example.com/${n}">A link</a></p>`,
        })),
      };
    },
  });
  for (const id of [MINE, THEIRS]) {
    addBook(id, { title: id, format: "virtual", fileLocal: false });
    bindVirtualBook(id, { pluginId: "feeds", providerId: "feed", key: id });
    stops.push(async () => {
      unbindVirtualBook(id);
      await flushLocalKV();
    });
  }
}

const code = (call: () => unknown) =>
  (async () => call())().then(
    () => null,
    (error: unknown) => (error as { code?: string }).code ?? String(error),
  );
const books = (library: Library) => library.queries.books;
const commands = (library: Library) => library.commands!.books;
const mine: PluginBookAccess = { mode: "book", bookId: MINE };

/** Every read that names a book, asked about one. */
async function readsOf(id: string) {
  const owner = plugin(`probe-${id}`);
  const { contentVersion } = await books(owner).getNavigationToc(id);
  const page = { bookId: id, contentVersion };
  const [hit] = (await books(owner).searchLocations({ bookId: id, query: "lighthouse" })).hits;
  const [link] = (await books(owner).listReferences({ ...page, sectionIndex: 0 })).items;
  const reads: Record<string, (library: Library) => Promise<unknown>> = {
    get: (library) => books(library).get(id),
    getToc: (library) => books(library).getToc(id),
    getMetadata: (library) => books(library).getMetadata(id),
    getTextState: (library) => books(library).getTextState(id),
    getContentState: (library) => books(library).getContentState(id),
    getChapterText: (library) => books(library).getChapterText(id, 1),
    getNavigationToc: (library) => books(library).getNavigationToc(id),
    listNavigationTargets: (library) => books(library).listNavigationTargets({ ...page, kind: "sections" }),
    searchLocations: (library) => books(library).searchLocations({ bookId: id, query: "lighthouse", limit: 1 }),
    readRange: (library) => books(library).readRange({ range: { ...page, cfi: hit!.location.cfi! } }),
    listReferences: (library) => books(library).listReferences({ ...page, sectionIndex: 1 }),
    readReference: (library) => books(library).readReference({ reference: link!.reference }),
    listImages: (library) => books(library).listImages({ ...page, sectionIndex: 0 }),
    searchText: (library) => books(library).searchText({ bookId: id, queries: ["lighthouse"] }),
  };
  return reads;
}

test("a plugin limited to one book reads of it all an unlimited one does, and nothing of another", () =>
  withDom(async () => {
    shelf();
    const all = plugin("all");
    const one = plugin("one", mine);
    for (const [name, read] of Object.entries(await readsOf(MINE)))
      expect({ [name]: await read(one) }).toEqual({ [name]: await read(all) });
    for (const [name, read] of Object.entries(await readsOf(THEIRS))) {
      expect(await read(all)).toBeDefined();
      const before = native.calls.length;
      expect({ [name]: await code(() => read(one)) }).toEqual({ [name]: outside.code });
      expect(native.calls).toHaveLength(before);
    }
  }));

test("its shelf holds that book alone, and a search across the shelf is refused", () =>
  withDom(async () => {
    shelf();
    const one = plugin("one", mine);
    expect((await books(plugin("all")).list()).map((book) => book.id)).toEqual([MINE, THEIRS]);
    expect((await books(one).list()).map((book) => book.id)).toEqual([MINE]);
    const fields = { bookIds: [THEIRS, MINE], fields: ["publisher"] };
    expect(await books(plugin("all3")).listMetadata(fields)).toHaveLength(2);
    expect(await books(one).listMetadata(fields)).toEqual([{ bookId: MINE, fields: { publisher: "Harbour" } }]);
    expect(await books(one).listFormats()).toEqual(await books(plugin("all2")).listFormats());
    for (const input of [{ queries: ["lighthouse"] }, undefined])
      expect(await code(() => books(one).searchText(input as never))).toBe(outside.code);
  }));

test("it changes that book as an unlimited plugin does, and never another", () =>
  withDom(async () => {
    shelf();
    const all = plugin("all");
    const one = plugin("one", mine);
    const changes: Record<string, (library: Library, id: string) => Promise<unknown>> = {
      editMetadata: (library, id) => commands(library).editMetadata(id, { title: "New" }),
      editFields: (library, id) => commands(library).editFields(id, { fields: { publisher: "Harbour" } }),
      changeTags: (library, id) => commands(library).changeTags([id], { add: ["sea"] }),
      rate: (library, id) => commands(library).rate(id, 4),
      setStarred: (library, id) => commands(library).setStarred(id, true),
      remove: (library, id) => commands(library).remove(id),
    };
    const written = async (change: () => Promise<unknown>) => {
      events.length = 0;
      const result = await change();
      return { result, events: events.map(({ type, payload }) => ({ type, payload })) };
    };
    for (const [name, change] of Object.entries(changes)) {
      expect({ [name]: await written(() => change(one, MINE)) }).toEqual({
        [name]: await written(() => change(all, MINE)),
      });
      expect({ [name]: events.length }).toEqual({ [name]: 1 });
      events.length = 0;
      expect({ [name]: await code(() => change(one, THEIRS)) }).toEqual({ [name]: outside.code });
      expect(events).toEqual([]);
    }
    // Tags name a list of books: one book means exactly that one.
    for (const ids of [[], [MINE, THEIRS], [THEIRS], MINE])
      expect(await code(() => commands(one).changeTags(ids as never, { add: ["sea"] }))).toBe(outside.code);
    expect(events).toEqual([]);
  }));

test("it has its own book's text prepared and waits for the result; another book's is refused", () =>
  withDom(async () => {
    shelf();
    const one = plugin("one", mine);
    const ready = await commands(one).prepareText(MINE);
    expect(ready).toMatchObject({ bookId: MINE, status: "ready" });
    expect(await books(one).getTextState(MINE)).toEqual(ready);
    expect(await commands(one).prepareText(MINE, { rebuild: true })).toMatchObject({ bookId: MINE, status: "ready" });
    expect(await code(() => commands(one).prepareText(THEIRS))).toBe(outside.code);
    expect((await books(plugin("all")).getTextState(THEIRS)).status).toBe("unprepared");
  }));

test("text being prepared stops when the plugin calls it off, or when the reader leaves the book", () =>
  withDom(async () => {
    shelf();
    const wait = Promise.withResolvers<void>();
    loading = wait.promise;
    const stop = new AbortController();
    const calledOff = commands(plugin("all")).prepareText(THEIRS, undefined, { signal: stop.signal });
    readingRuntime.begin(MINE);
    const left = commands(plugin("open", { mode: "current" })).prepareText(MINE);
    const outcomes = Promise.allSettled([calledOff, left]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    stop.abort();
    readingRuntime.begin(THEIRS);
    expect(await outcomes).toMatchObject([{ reason: { name: "AbortError" } }, { reason: outside }]);
    wait.resolve();
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (const id of [MINE, THEIRS]) expect((await books(plugin("after")).getTextState(id)).status).not.toBe("ready");
  }));

test("a store that answers with another book than the one asked for shows the plugin nothing", async () => {
  const one = plugin("one", mine);
  expect(await books(one).getMetadata(MINE)).toMatchObject({ bookId: MINE });
  // Two books merged into one: the store answers for the one that was kept.
  native.answer("library_get_book_metadata", {
    bookId: THEIRS,
    fields: [],
    tags: [],
    rating: null,
    extractedVersion: null,
  });
  expect(await code(() => books(one).getMetadata(MINE))).toBe(outside.code);
  native.answer("library_get_book_metadata", null);
  expect(await books(one).getMetadata(MINE)).toBeNull();
});

test("a plugin limited to the open book keeps nothing it asked for once the reader has moved on", async () => {
  addBook(MINE);
  addBook(THEIRS);
  const open = plugin("open", { mode: "current" });
  // Nothing is open: there is no book to speak of.
  expect(await code(() => books(open).list())).toBe(outside.code);
  expect(await code(() => books(open).get(MINE))).toBe(outside.code);

  readingRuntime.begin(MINE);
  expect(await books(open).get(MINE)).toMatchObject({ id: MINE });
  expect((await books(open).list()).map((book) => book.id)).toEqual([MINE]);
  for (const read of [() => books(open).get(MINE), () => books(open).list()]) {
    readingRuntime.begin(MINE);
    const movesOn = <T>(answer: T): T => {
      readingRuntime.begin(THEIRS);
      return answer;
    };
    native.answer("library_load", () => movesOn([...shelved.values()]));
    native.answer("library_get_book", ({ id }: { id: string }) => movesOn(shelved.get(id) ?? null));
    expect(await code(read)).toBe(outside.code);
  }
  native.answer("library_get_book", ({ id }: { id: string }) => shelved.get(id) ?? null);
  // A write cannot be taken back when the reader moves on mid-way, so the open book is not written to.
  for (const id of [MINE, THEIRS]) expect(await code(() => commands(open).rate(id, 3))).toBe(outside.code);
  expect(events).toEqual([]);
});

// ─── Virtual books ────────────────────────────────────────────────────────

test("a virtual book needs a named provider, a bounded key and a title", async () => {
  const { addVirtualBook } = commands(plugin("maker"));
  const good = { providerId: "feed", key: "one", title: "Feed" };
  for (const input of [
    undefined,
    { ...good, providerId: 1 },
    { ...good, providerId: "" },
    { ...good, providerId: "  " },
    { ...good, providerId: "p".repeat(257) },
    { ...good, key: 1 },
    { ...good, key: "" },
    { ...good, key: "k".repeat(8193) },
    { ...good, title: undefined },
    { ...good, author: null },
  ])
    expect(await code(() => addVirtualBook(input as never))).toBe("plugin/invalid-argument");
  expect(native.callsTo("virtual_book_create")).toEqual([]);

  const longest = { providerId: "p".repeat(256), key: "k".repeat(8192), title: "Feed", author: "Someone" };
  const book = await addVirtualBook(longest);
  stops.push(async () => {
    unbindVirtualBook(book.id);
    await flushLocalKV();
  });
  expect(book).toMatchObject({ title: "Feed", author: "Someone", format: "virtual" });
  const binding = { pluginId: "maker", providerId: longest.providerId, key: longest.key };
  expect(findVirtualBookId(binding)).toBe(book.id);
  const [created] = native.callsTo("virtual_book_create") as Array<{ binding: unknown; events: EventRowWire[] }>;
  expect(created!.binding).toEqual(binding);
  expect(created!.events[0]).toMatchObject({ aggregateId: book.id, origin: "plugin:maker" });
});

test("adding the same source again retitles its book, and its own plugin alone can remove it", async () => {
  const maker = commands(plugin("maker"));
  const source = { providerId: "feed", key: "one" };
  const first = await maker.addVirtualBook({ ...source, title: "Feed", author: "Someone" });
  events.length = 0;
  // Without a new author, the one it has stays.
  expect(await maker.addVirtualBook({ ...source, title: "Renamed" })).toMatchObject({
    id: first.id,
    title: "Renamed",
    author: "Someone",
  });
  expect(native.callsTo("virtual_book_create")).toHaveLength(1);
  expect(events).toMatchObject([{ payload: { bookId: first.id, title: "Renamed" } }]);

  events.length = 0;
  await commands(plugin("stranger")).removeVirtualBook(source);
  expect(await code(() => maker.removeVirtualBook({ ...source, expectedBookId: "another" }))).toBe("reader/superseded");
  for (const expectedBookId of ["", " ", "b".repeat(257)])
    expect(await code(() => maker.removeVirtualBook({ ...source, expectedBookId }))).toBe("plugin/invalid-argument");
  expect(events).toEqual([]);
  await maker.removeVirtualBook({ ...source, expectedBookId: first.id });
  expect(events).toMatchObject([{ type: "book.removed", payload: { bookId: first.id } }]);
  expect(findVirtualBookId({ pluginId: "maker", ...source })).toBeNull();
});

test("a source bound to a book of the reader's own is refused instead of renaming that book", async () => {
  addBook("epub", { title: "The reader's", format: "epub" });
  bindVirtualBook("epub", { pluginId: "maker", providerId: "feed", key: "one" });
  stops.push(async () => {
    unbindVirtualBook("epub");
    await flushLocalKV();
  });
  const { addVirtualBook } = commands(plugin("maker"));
  expect(await code(() => addVirtualBook({ providerId: "feed", key: "one", title: "Feed" }))).toBe("db/error");
  expect(events).toEqual([]);
});

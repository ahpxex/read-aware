import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginBook } from "@read-aware/plugin-types";
import {
  acceptableTags,
  calibreFields,
  chooseFormat,
  fieldsToWrite,
  importLibrary,
  type ImportPort,
  type ImportState,
} from "../src/importer";
import type { CalibreBook } from "../src/calibre-library";

const dir = mkdtempSync(join(tmpdir(), "calibre-import-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const SCHEMA = readFileSync(join(import.meta.dir, "fixtures/calibre-9.19-schema.sql"), "utf8");

const FORMATS = [
  { format: "epub", extensions: ["epub"], mimeTypes: [] },
  { format: "pdf", extensions: ["pdf"], mimeTypes: [] },
  { format: "mobi", extensions: ["mobi", "prc"], mimeTypes: [] },
  { format: "azw3", extensions: ["azw3", "azw", "kf8"], mimeTypes: [] },
  { format: "txt", extensions: ["txt"], mimeTypes: [] },
] as never[];

let counter = 0;
function database(fill: (db: Database) => void): Uint8Array {
  const path = join(dir, `metadata-${counter++}.db`);
  const db = new Database(path, { create: true });
  db.run(SCHEMA);
  fill(db);
  db.close();
  return new Uint8Array(readFileSync(path));
}

/** Two Calibre books: one in two formats with full metadata, one only in a format ReadAware cannot read. */
const LIBRARY = database((db) => {
  db.run(`INSERT INTO books (id, title, pubdate, series_index, author_sort, path, uuid, has_cover) VALUES
          (1, 'Dune', '1965-08-01 12:00:00+00:00', 1, 'Herbert, Frank', 'Frank Herbert/Dune (1)', 'u-dune', 1),
          (2, 'Old Thing', '0101-01-01 00:00:00+00:00', 1, NULL, 'Someone/Old Thing (2)', 'u-old', 0)`);
  db.run("INSERT INTO authors (id, name, sort) VALUES (1, 'Frank Herbert', 'Herbert, Frank')");
  db.run("INSERT INTO books_authors_link (book, author) VALUES (1, 1)");
  db.run("INSERT INTO tags (id, name) VALUES (1, 'sf'), (2, 'classics')");
  db.run("INSERT INTO books_tags_link (book, tag) VALUES (1, 1), (1, 2)");
  db.run("INSERT INTO series (id, name, sort) VALUES (1, 'Dune Chronicles', 'Dune Chronicles')");
  db.run("INSERT INTO books_series_link (book, series) VALUES (1, 1)");
  db.run("INSERT INTO ratings (id, rating) VALUES (1, 9)");
  db.run("INSERT INTO books_ratings_link (book, rating) VALUES (1, 1)");
  db.run("INSERT INTO identifiers (book, type, val) VALUES (1, 'isbn', '9780441013593'), (1, 'goodreads', '44767458')");
  db.run(`INSERT INTO data (book, format, uncompressed_size, name) VALUES
          (1, 'MOBI', 10, 'Dune - Frank Herbert'), (1, 'EPUB', 20, 'Dune - Frank Herbert'),
          (2, 'LIT', 5, 'Old Thing - Someone')`);
});

type Call = [string, ...unknown[]];

function fakePort(options: {
  files?: Record<string, Uint8Array>;
  /** Files the picked folder holds, beyond metadata.db (book files live in subfolders). */
  absent?: string[];
  importStatus?: "imported" | "duplicate";
  fileTitle?: string;
  existingBook?: Partial<PluginBook>;
  metadata?: { field: string; value: unknown; source: string }[];
  memory?: Record<string, string>;
  living?: string[];
  fail?: Partial<Record<string, string>>;
  now?: () => number;
  onImport?: () => void;
}) {
  const calls: Call[] = [];
  const open = new Set<string>();
  const memory = { ...options.memory };
  const files: Record<string, Uint8Array> = { "metadata.db": LIBRARY, ...options.files };
  for (const name of options.absent ?? []) delete files[name];
  let next = 0;
  const maybeFail = (name: string) => {
    const code = options.fail?.[name];
    if (code) throw Object.assign(new Error(name), { code });
  };
  const port: ImportPort = {
    async openDirectoryFile(_id, path) {
      calls.push(["open", path]);
      maybeFail(`open:${path}`);
      // The host rejects a name that is not in the folder with fs/not-found.
      if (!files[path] && !path.includes("/")) throw Object.assign(new Error(path), { code: "fs/not-found" });
      const id = `r${next++}`;
      open.add(id);
      const size = path === "metadata.db" ? files[path]!.length : 1;
      return { id, name: path, mimeType: "", size, state: "ready", expiresAt: 0, source: "picked" };
    },
    async read(_id, offset, length) {
      // Chunks smaller than asked for, to prove the loop follows nextOffset.
      const bytes = files["metadata.db"]!;
      const end = Math.min(bytes.length, offset + Math.min(length, 4096));
      return { data: bytes.slice(offset, end).buffer, nextOffset: end, eof: end >= bytes.length };
    },
    async release(id) {
      open.delete(id);
    },
    listFormats: async () => FORMATS,
    async getBook(bookId) {
      return (options.living ?? []).includes(bookId) ? ({ id: bookId } as PluginBook) : null;
    },
    async getMetadata(bookId) {
      return {
        bookId,
        fields: (options.metadata ?? []).map((field) => ({ ...field, candidates: [] })),
        tags: [],
        rating: null,
        extractedVersion: 3,
      } as never;
    },
    async importResource(id) {
      calls.push(["import", id]);
      options.onImport?.();
      maybeFail("import");
      return {
        status: options.importStatus ?? "imported",
        book: { id: "rb-1", title: options.fileTitle ?? "dune_file", ...options.existingBook } as PluginBook,
      };
    },
    async editTitle(bookId, title) {
      calls.push(["title", bookId, title]);
    },
    async editFields(bookId, fields) {
      calls.push(["fields", bookId, fields]);
      maybeFail("fields");
    },
    async addTags(bookId, tags) {
      calls.push(["tags", bookId, tags]);
    },
    async rate(bookId, rating) {
      calls.push(["rate", bookId, rating]);
    },
    async chooseCover(bookId, resourceId) {
      calls.push(["cover", bookId, resourceId]);
      maybeFail("cover");
    },
    recall: async (key) => memory[key] ?? null,
    async remember(key, bookId) {
      memory[key] = bookId;
    },
    now: options.now ?? (() => 0),
  };
  return { port, calls, open, memory };
}

async function run(port: ImportPort, signal = new AbortController().signal, expiresAt = Infinity) {
  const states: ImportState[] = [];
  const final = await importLibrary(port, {
    directory: { id: "dir", expiresAt },
    signal,
    onState: (state) => states.push(state),
  });
  return { final, states };
}

test("a new book comes in as its best format with Calibre's metadata and cover", async () => {
  const f = fakePort({});
  const { final, states } = await run(f.port);
  expect(states[0]).toEqual({ phase: "reading" });
  expect(final).toMatchObject({
    phase: "done",
    total: 2,
    handled: 2,
    imported: 1,
    existing: 0,
    failed: [],
    incomplete: [],
    unreadable: [{ title: "Old Thing", formats: ["LIT"] }],
    otherFormats: [{ title: "Dune", formats: ["MOBI"] }],
  });
  expect(f.calls).toContainEqual(["open", "Frank Herbert/Dune (1)/Dune - Frank Herbert.epub"]);
  expect(f.calls).toContainEqual(["title", "rb-1", "Dune"]);
  const fields = f.calls.find((call) => call[0] === "fields")![2] as Record<string, unknown>;
  expect(fields).toMatchObject({
    authors: ["Frank Herbert"],
    authorSort: "Herbert, Frank",
    series: "Dune Chronicles",
    seriesIndex: 1,
    identifiers: [
      { scheme: "isbn", value: "9780441013593" },
      { scheme: "goodreads", value: "44767458" },
    ],
  });
  expect(f.calls).toContainEqual(["tags", "rb-1", ["sf", "classics"]]);
  expect(f.calls).toContainEqual(["rate", "rb-1", 4.5]);
  expect(f.calls).toContainEqual(["open", "Frank Herbert/Dune (1)/cover.jpg"]);
  expect(f.calls.some((call) => call[0] === "cover")).toBe(true);
  expect(f.memory["book:u-dune"]).toBe("rb-1");
  // Every snapshot it opened — database, book, cover — was released.
  expect(f.open.size).toBe(0);
});

test("a book one tag short of the host's limit gains one tag, and the rest are reported", async () => {
  const held = Array.from({ length: 63 }, (_, index) => `tag-${index}`);
  const f = fakePort({ importStatus: "duplicate", existingBook: { title: "Dune", tags: held } });
  const { final } = await run(f.port);
  expect(f.calls.filter((call) => call[0] === "tags")).toEqual([["tags", "rb-1", ["sf"]]]);
  expect(final).toMatchObject({ incomplete: [{ title: "Dune" }] });
});

test("a book already on the shelf only gains what it lacks", async () => {
  const f = fakePort({
    importStatus: "duplicate",
    existingBook: { title: "My Dune", rating: 3, tags: ["mine"] },
    metadata: [
      { field: "series", value: "My series", source: "user" },
      { field: "authors", value: ["F. Herbert"], source: "file" },
      { field: "publisher", value: null, source: "file" },
    ],
  });
  const { final } = await run(f.port);
  expect(final).toMatchObject({ imported: 0, existing: 1 });
  expect(f.calls.some((call) => call[0] === "title")).toBe(false);
  expect(f.calls.some((call) => call[0] === "rate")).toBe(false);
  expect(f.calls.some((call) => call[0] === "cover")).toBe(false);
  const fields = f.calls.find((call) => call[0] === "fields")![2] as Record<string, unknown>;
  // The reader's series and the file's authors stay; what the book lacks comes from Calibre.
  expect(fields.series).toBeUndefined();
  expect(fields.authors).toBeUndefined();
  expect(fields.identifiers).toBeDefined();
  expect(f.calls).toContainEqual(["tags", "rb-1", ["sf", "classics"]]);
});

test("a second run skips what the first imported, and re-imports a book removed since", async () => {
  const kept = fakePort({ memory: { "book:u-dune": "rb-1" }, living: ["rb-1"] });
  expect((await run(kept.port)).final).toMatchObject({ previously: 1, imported: 0 });
  expect(kept.calls.some((call) => call[0] === "import")).toBe(false);

  const removed = fakePort({ memory: { "book:u-dune": "gone" }, living: [] });
  expect((await run(removed.port)).final).toMatchObject({ previously: 0, imported: 1 });
});

test("a book that fails to import is listed and its file released; a part that fails leaves the book imported", async () => {
  const refused = fakePort({ fail: { import: "book/unsupported-encryption" } });
  expect((await run(refused.port)).final).toMatchObject({
    imported: 0,
    failed: [{ title: "Dune", code: "book/unsupported-encryption" }],
  });
  expect(refused.open.size).toBe(0);
  // Not remembered: the next run tries again.
  expect(refused.memory["book:u-dune"]).toBeUndefined();

  const badCover = fakePort({ fail: { cover: "library/invalid-cover" } });
  const { final } = await run(badCover.port);
  expect(final).toMatchObject({
    imported: 1,
    failed: [],
    incomplete: [{ title: "Dune", code: "library/invalid-cover" }],
  });
  expect(badCover.calls.some((call) => call[0] === "rate")).toBe(true);
  expect(badCover.open.size).toBe(0);
});

test("stopping, and a folder grant running out, end the run between books", async () => {
  const controller = new AbortController();
  const stopped = fakePort({ onImport: () => controller.abort() });
  expect((await run(stopped.port, controller.signal)).final).toMatchObject({ phase: "cancelled", handled: 1 });

  let clock = 0;
  const expiring = fakePort({ now: () => clock, onImport: () => (clock = 2000) });
  expect((await run(expiring.port, new AbortController().signal, 1000)).final).toMatchObject({
    phase: "expired",
    handled: 1,
  });
});

test("a folder without metadata.db, or with Calibre mid-write, is refused before anything is imported", async () => {
  const empty = fakePort({ absent: ["metadata.db"] });
  expect((await run(empty.port)).final).toEqual({ phase: "failed", code: "calibre/not-a-library" });
  const busy = fakePort({ files: { "metadata.db-journal": new Uint8Array(1) } });
  expect((await run(busy.port)).final).toEqual({ phase: "failed", code: "calibre/library-busy" });
  expect(busy.open.size).toBe(0); // the journal opened to detect it is released
  expect([...empty.calls, ...busy.calls].some((call) => call[0] === "import")).toBe(false);
  // Any other failure to open the database is reported as itself, not as "not a library".
  const denied = fakePort({ fail: { "open:metadata.db": "fs/permission-denied" } });
  expect((await run(denied.port)).final).toEqual({ phase: "failed", code: "fs/permission-denied" });
});

test("the library is found by opening its files by name, never by listing a folder", async () => {
  const library = fakePort({});
  await run(library.port);
  expect(library.calls.slice(0, 2)).toEqual([
    ["open", "metadata.db-journal"],
    ["open", "metadata.db"],
  ]);
  expect("listDirectory" in library.port).toBe(false);
});

test("format choice prefers reflowable formats and skips ones ReadAware does not read", () => {
  const entry = (format: string) => ({ format, path: `b/x.${format.toLowerCase()}`, size: 1 });
  expect(chooseFormat([entry("PDF"), entry("AZW3"), entry("EPUB")], FORMATS)!.chosen.format).toBe("EPUB");
  expect(chooseFormat([entry("PDF"), entry("AZW")], FORMATS)!.chosen.format).toBe("AZW");
  expect(chooseFormat([entry("LIT"), entry("DJVU")], FORMATS)).toBeNull();
});

test("fields stay within the host's limits; a bad ISBN or oversized tag is left behind", () => {
  const book = {
    authors: ["A"],
    authorSort: null,
    series: null,
    seriesIndex: 1,
    publisher: null,
    published: null,
    languages: [],
    identifiers: [
      { scheme: "isbn", value: "not-an-isbn" },
      { scheme: "isbn", value: "978-0-441-01359-3" },
    ],
    description: "x".repeat(30000),
  } as unknown as CalibreBook;
  const fields = calibreFields(book);
  expect(fields.identifiers).toEqual([{ scheme: "isbn", value: "9780441013593" }]);
  expect((fields.description as string).length).toBe(20000);
  expect(fields.seriesIndex).toBeUndefined();
  expect(acceptableTags(["ok", "y".repeat(65), " spaced  out "], 64)).toEqual({
    kept: ["ok", " spaced  out "],
    dropped: 1,
  });
  // The host counts characters after collapsing spaces, not UTF-16 units: 64 is the longest tag it takes.
  const longest = ["y".repeat(64), "書".repeat(64), "🐉".repeat(64), ` ${"y".repeat(31)}   ${"y".repeat(32)} `];
  expect(acceptableTags([...longest, "🐉".repeat(65), "  "], 64)).toEqual({ kept: longest, dropped: 2 });
  expect(acceptableTags(["a", "b", "c"], 2)).toEqual({ kept: ["a", "b"], dropped: 1 });
  // An added book takes every differing value; nothing is rewritten that already matches.
  expect(
    fieldsToWrite(
      { series: "S", publisher: "P" },
      {
        bookId: "b",
        fields: [{ field: "series", value: "S", source: "file", candidates: [] }],
      } as never,
      true,
    ),
  ).toEqual({ publisher: "P" });
});

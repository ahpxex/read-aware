/**
 * "Open with ReadAware" as the desktop shell delivers it: paths parked
 * natively, drained when the library is ready and on every ping
 * (`external-open-request`), imported, and the last one opened in the reader.
 * The native queue answers (`external_open_take`, `external_open_is_current`,
 * `book_file_size`); the import and the reader are the caller's.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, StrictMode } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { eventually } from "@tests/helpers/eventually";
import type { ExternalOpenFile } from "../lib/external-open";
import type { BookImportSource, LibraryBook } from "../lib/library-types";
import type { ImportOutcome } from "./useBookImport";
import { useExternalBookOpens } from "./useExternalBookOpens";

let app: AppDom;
/** The batches waiting: a path, as a computer hands one over, or a document as a phone does. */
let queue: (string | ExternalOpenFile)[][];
let imported: BookImportSource[][];
let opened: string[];
let errors: unknown[];
/** What the import makes of a batch; a test may hold it or change it. */
let importing: (sources: BookImportSource[]) => Promise<ImportOutcome[]>;

const asBook = (source: BookImportSource): ImportOutcome => ({
  status: "imported",
  book: {
    ...libraryBookRow(source.kind === "native-path" ? source.name : "", { title: "" }),
    coverUrl: null,
  } as LibraryBook,
});

beforeEach(async () => {
  app = await installAppDom();
  [queue, imported, opened, errors] = [[], [], [], []];
  importing = async (sources) => sources.map(asBook);
  app.native
    .answer("external_open_take", () => ({
      epoch: "epoch-1",
      files: (queue.shift() ?? []).map((file) =>
        typeof file === "string" ? { path: file, name: null, size: null } : file,
      ),
    }))
    .answer("external_open_is_current", true)
    .answer("book_file_size", ({ path }: { path: string }) => path.length);
});
afterEach(() => app.cleanup());

function Opens({ ready = true }: { ready?: boolean }) {
  useExternalBookOpens({
    enabled: ready,
    importSources: (sources) => {
      imported.push(sources);
      return importing(sources);
    },
    openBook: (book) => opened.push(book.id),
    reportError: (error) => errors.push(error),
  });
  return null;
}
const taken = () => app.native.callsTo("external_open_take").length;

test("files the app was launched with wait for the library, are imported together, and the last one opens", async () => {
  queue = [["/Users/reader/walden.epub", "/Users/reader/emma.epub"]];
  await app.render(<Opens ready={false} />);
  await act(async () => {});
  expect(taken()).toBe(0);

  await app.render(<Opens />);
  await eventually(() => expect(opened).toEqual(["emma.epub"]));
  expect(imported).toEqual([
    [
      {
        kind: "native-path",
        path: "/Users/reader/walden.epub",
        name: "walden.epub",
        size: 25,
        externalOpenEpoch: "epoch-1",
      },
      {
        kind: "native-path",
        path: "/Users/reader/emma.epub",
        name: "emma.epub",
        size: 23,
        externalOpenEpoch: "epoch-1",
      },
    ],
  ]);
  expect(errors).toEqual([]);
});

test("an app opened by itself imports and opens nothing", async () => {
  await app.render(<Opens />);
  await eventually(() => expect(taken()).toBe(1));
  await act(async () => {});
  expect([imported, opened, errors]).toEqual([[], [], []]);
});

test("a document a phone names by its provider keeps the name and size the provider gave", async () => {
  const path = "content://com.android.providers.downloads.documents/document/31";
  queue = [[{ path, name: "walden.epub", size: 2048 }]];
  await app.render(<Opens />);
  await eventually(() => expect(opened).toEqual(["walden.epub"]));
  expect(imported).toEqual([
    [{ kind: "native-path", path, name: "walden.epub", size: 2048, externalOpenEpoch: "epoch-1" }],
  ]);
  expect(app.native.callsTo("book_file_size")).toEqual([]);
});

test("a file opened while the app runs is taken at the ping", async () => {
  await app.render(<Opens />);
  await eventually(() => expect(taken()).toBe(1));
  queue = [["/books/walden.epub"]];
  await app.emit("external-open-request");
  await eventually(() => expect(opened).toEqual(["walden.epub"]));
});

test("files that arrive during an import wait for it, and none is left behind", async () => {
  const first = Promise.withResolvers<void>();
  importing = async (sources) => {
    if (imported.length === 1) await first.promise;
    return sources.map(asBook);
  };
  queue = [["/books/walden.epub"]];
  await app.render(<Opens />);
  await eventually(() => expect(imported).toHaveLength(1));

  queue = [["/books/emma.epub"]];
  await app.emit("external-open-request");
  await app.emit("external-open-request");
  // Two imports at once would both read the shelf before either book is on it.
  expect(taken()).toBe(1);
  expect(imported).toHaveLength(1);

  await act(async () => first.resolve());
  await eventually(() => expect(opened).toEqual(["walden.epub", "emma.epub"]));
  expect(imported).toHaveLength(2);
});

test("a batch from before a restore is dropped, before the import or before it opens", async () => {
  app.native.answer("external_open_is_current", false);
  queue = [["/books/walden.epub"]];
  await app.render(<Opens />);
  await eventually(() => expect(app.native.callsTo("external_open_is_current")).toEqual([{ epoch: "epoch-1" }]));
  await act(async () => {});
  expect([imported, opened]).toEqual([[], []]);

  // Current when it is imported, not when it would open.
  let checks = 0;
  app.native.answer("external_open_is_current", () => ++checks === 1);
  queue = [["/books/emma.epub"]];
  await app.emit("external-open-request");
  await eventually(() => expect(checks).toBe(2));
  await act(async () => {});
  expect(imported).toHaveLength(1);
  expect(opened).toEqual([]);
});

test("a batch none of whose files could be imported opens nothing", async () => {
  importing = async () => [];
  queue = [["/books/broken.epub"]];
  await app.render(<Opens />);
  await eventually(() => expect(imported).toHaveLength(1));
  await act(async () => {});
  expect([opened, errors]).toEqual([[], []]);
});

test("a queue that can't be read is reported, and the next file still opens", async () => {
  app.native.fail("external_open_take", "db/locked", "database is locked");
  await app.render(<Opens />);
  await eventually(() => expect(errors).toMatchObject([{ code: "db/locked" }]));

  app.native.answer("external_open_take", () => ({
    epoch: "epoch-1",
    files: (queue.shift() ?? []).map((file) =>
      typeof file === "string" ? { path: file, name: null, size: null } : file,
    ),
  }));
  queue = [["/books/walden.epub"]];
  await app.emit("external-open-request");
  await eventually(() => expect(opened).toEqual(["walden.epub"]));
});

test("a screen gone during the import opens nothing, and takes no more files", async () => {
  const held = Promise.withResolvers<void>();
  importing = async (sources) => {
    await held.promise;
    return sources.map(asBook);
  };
  queue = [["/books/walden.epub"]];
  await app.render(<Opens />);
  await eventually(() => expect(imported).toHaveLength(1));
  await app.render(<></>);
  queue = [["/books/emma.epub"]];
  await act(async () => held.resolve());
  await app.emit("external-open-request");
  expect([opened, errors]).toEqual([[], []]);
  expect(taken()).toBe(1);
});

test("a mount React abandons leaves the queue for the one that stays", async () => {
  queue = [["/books/walden.epub"]];
  await app.render(
    <StrictMode>
      <Opens />
    </StrictMode>,
  );
  await eventually(() => expect(opened).toEqual(["walden.epub"]));
  expect(taken()).toBe(1);
});

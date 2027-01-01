/** What the shelf reads when the library changes: the named books, not everything, and never nothing. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { getDefaultStore } from "jotai";
import { emitAppEvent } from "@/platform/app-events";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import type { LibraryBookRow } from "../lib/library-types";
import { libraryBooksAtom, libraryCollectionsAtom, libraryReadyAtom } from "../state/library-store";
import { useLibraryStore } from "./useLibraryStore";

let app: AppDom;
let rows: Map<string, LibraryBookRow>;
const failures: unknown[] = [];

function Shelf() {
  const { books, collections } = useLibraryStore({ reportError });
  return (
    <>
      <p role="status">{books.map(({ title }) => title).join(", ")}</p>
      <p role="note">{collections.map(({ name }) => name).join(", ")}</p>
    </>
  );
}
const reportError = (error: unknown) => failures.push(error);
const titles = () => app.screen.getByRole("status").textContent!.split(", ").sort().join(", ");
const retitle = (id: string, title: string) => rows.set(id, { ...rows.get(id)!, title });
const changed = (...ids: string[]) => ids.forEach((bookId) => emitAppEvent("book-changed", { bookId }, "user"));

beforeEach(async () => {
  app = await installAppDom();
  failures.length = 0;
  rows = new Map(["a", "b", "c"].map((id) => [id, { ...libraryBookRow(id), title: id.toUpperCase() }]));
  getDefaultStore().set(libraryBooksAtom, []);
  getDefaultStore().set(libraryCollectionsAtom, []);
  getDefaultStore().set(libraryReadyAtom, false);
  app.native
    .answer("library_load", () => [...rows.values()])
    .answer("library_get_book", ({ id }: { id: string }) => rows.get(id) ?? null)
    .answer("library_get_books", ({ ids }: { ids: string[] }) => ids.flatMap((id) => rows.get(id) ?? []))
    .answer("library_list_collections", [])
    .answer("library_books_needing_extraction", [])
    // The stats, where another test of the run has loaded them, follow the library too.
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
});
afterEach(() => app.cleanup());

test("books a command names are read together, without the rest of the library", async () => {
  await app.render(<Shelf />);
  await eventually(() => expect(titles()).toBe("A, B, C"));
  retitle("a", "A2");
  retitle("b", "B2");
  rows.set("d", { ...libraryBookRow("d"), title: "D" });
  rows.delete("c");
  await act(async () => changed("a", "b", "c", "d"));
  await eventually(() => expect(titles()).toBe("A2, B2, D"));
  expect(app.native.callsTo("library_get_books")).toEqual([{ ids: ["a", "b", "c", "d"] }]);
  expect(app.native.callsTo("library_load")).toHaveLength(1);
  expect(app.native.callsTo("library_list_collections")).toHaveLength(1);
});

test("a new collection reads the collections and no book", async () => {
  await app.render(<Shelf />);
  await eventually(() => expect(titles()).toBe("A, B, C"));
  app.native.answer("library_list_collections", [
    { id: "p", name: "Philosophy", createdAt: "2026-01-01T00:00:00Z", lastOpenedAt: null },
  ]);
  await act(async () => emitAppEvent("collections-changed", {}, "user"));
  await eventually(() => expect(app.screen.getByRole("note").textContent).toBe("Philosophy"));
  expect(app.native.callsTo("library_load")).toHaveLength(1);
});

test("books that change during a long read neither hold the shelf back nor show their old state", async () => {
  const reads: Array<() => void> = [];
  app.native.answer("library_load", () => {
    const sample = [...rows.values()];
    return new Promise((resolve) => reads.push(() => resolve(sample)));
  });
  await app.render(<Shelf />);
  await eventually(() => expect(reads).toHaveLength(1));
  // An import lands covers all along the first read, which was made before them.
  retitle("a", "A2");
  await act(async () => changed("a"));
  await act(async () => reads[0]!());
  await eventually(() => expect(titles()).toBe("A2, B, C"));
  expect(app.native.callsTo("library_load")).toHaveLength(1);

  // A reload whose sample is older than what the shelf shows keeps the newer row.
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await eventually(() => expect(reads).toHaveLength(2));
  retitle("b", "B2");
  await act(async () => changed("b"));
  await act(async () => reads[1]!());
  await eventually(() => expect(titles()).toBe("A2, B2, C"));
  expect(app.native.callsTo("library_load")).toHaveLength(2);
  expect(failures).toEqual([]);
});

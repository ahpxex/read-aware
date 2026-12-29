/**
 * The shelf's optimistic book edits as the desktop app runs them: the library
 * controller's commands (`useLibraryCommands`, inside `useLibraryController`)
 * with the shelf's store read and live refresh, the library domain's
 * commands and their event commit. Only the native store answers
 * (`library_load`, `library_list_collections`, `library_get_book`,
 * `commit_events`, …). The edits are made from the harness's buttons, as the
 * book details dialog and the star make them.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { eventually } from "@tests/helpers/eventually";
import { emitAppEvent } from "@/platform/app-events";
import type { LibraryBookRow } from "../lib/library-types";
import {
  libraryBooksAtom,
  libraryCollectionsAtom,
  libraryLoadFailureAtom,
  libraryReadyAtom,
} from "../state/library-store";
import { useLibraryController } from "./useLibraryController";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // The shelf's projection is the app's module state: each test starts from a shelf never read.
  const store = getDefaultStore();
  store.set(libraryBooksAtom, [], "system");
  store.set(libraryCollectionsAtom, [], "system");
  store.set(libraryReadyAtom, false);
  store.set(libraryLoadFailureAtom, null);
  // Every library change also reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
});
afterEach(() => app.cleanup());

/** The shelf's titles and stars, and the edits the details dialog and the star make. */
function Shelf({ titles }: { titles: string[] }) {
  const library = useLibraryController();
  const walden = library.books.find((book) => book.id === "walden");
  return (
    <>
      <ul aria-label="Shelf">
        {library.books.map((book) => (
          <li key={book.id}>{`${book.title}${book.starred ? " ★" : ""}`}</li>
        ))}
      </ul>
      {walden &&
        titles.map((title) => (
          <button key={title} type="button" onClick={() => library.handleUpdateBookMetadata(walden, { title })}>
            {`Retitle ${title}`}
          </button>
        ))}
      {walden && (
        <button type="button" onClick={() => library.handleToggleStar(walden)}>
          Toggle star
        </button>
      )}
    </>
  );
}

function row(title: string, patch: Partial<LibraryBookRow> = {}): LibraryBookRow {
  return libraryBookRow("walden", { title, author: "Henry David Thoreau", ...patch });
}

/** The store's one book, read again on every library change and before every edit. */
function storeBook(book: LibraryBookRow) {
  const state = { book };
  app.native.answer("library_load", () => [state.book]);
  app.native.answer("library_list_collections", []);
  app.native.answer("library_books_needing_extraction", []);
  app.native.answer("library_get_book", () => state.book);
  return state;
}

/** Every commit waits until the test settles it. */
function heldCommits() {
  const held: Array<{ resolve: (value: unknown) => void; reject: (error: unknown) => void }> = [];
  app.native.answer("commit_events", () => new Promise((resolve, reject) => held.push({ resolve, reject })));
  return held;
}

const shelf = () => app.screen.getByRole("list", { name: "Shelf" }).textContent;
const locked = { code: "db/locked", message: "database is locked" };

test("a retitle refused after the shelf read the store again leaves the store's title, not the one before the edit", async () => {
  const store = storeBook(row("Walden"));
  await app.render(<Shelf titles={["Walden; or, Life in the Woods"]} />);
  await app.screen.findByText("Walden");
  const held = heldCommits();

  await app.user.click(app.screen.getByRole("button", { name: "Retitle Walden; or, Life in the Woods" }));
  expect(shelf()).toBe("Walden; or, Life in the Woods");
  await eventually(() => expect(held).toHaveLength(1));
  // Meanwhile another device's retitle syncs in, and the shelf reads the store again.
  store.book = row("Walden (1854)");
  await act(async () => emitAppEvent("library-changed", {}, "system"));
  await app.screen.findByText("Walden (1854)");

  await act(async () => held[0]!.reject(locked));

  expect((await app.screen.findByRole("status")).textContent).toContain("ReadAware is busy with your library");
  expect(shelf()).toBe("Walden (1854)");
});

test("a retitle refused before a later one was kept leaves the later title", async () => {
  const store = storeBook(row("Walden"));
  await app.render(<Shelf titles={["Walden; or, Life in the Woods", "Walden Pond"]} />);
  await app.screen.findByText("Walden");
  const held = heldCommits();

  await app.user.click(app.screen.getByRole("button", { name: "Retitle Walden; or, Life in the Woods" }));
  await app.user.click(app.screen.getByRole("button", { name: "Retitle Walden Pond" }));
  // The later retitle waits for the earlier one: one write of the book at a time.
  await eventually(() => expect(held).toHaveLength(1));
  await act(async () => held[0]!.reject(locked));
  expect((await app.screen.findByRole("status")).textContent).toContain("ReadAware is busy with your library");
  // While the later one is on its way, it is what the shelf shows.
  expect(shelf()).toBe("Walden Pond");

  await eventually(() => expect(held).toHaveLength(2));
  store.book = row("Walden Pond");
  const reads = app.native.callsTo("library_get_book").length;
  await act(async () => held[1]!.resolve({ appended: 1, applied: 1 }));

  await eventually(() => expect(app.native.callsTo("library_get_book").length).toBeGreaterThan(reads));
  expect(shelf()).toBe("Walden Pond");
});

test("two retitles the store both refuses leave the title the store has, not the first guess", async () => {
  storeBook(row("Walden"));
  await app.render(<Shelf titles={["Walden; or, Life in the Woods", "Walden Pond"]} />);
  await app.screen.findByText("Walden");
  const held = heldCommits();

  await app.user.click(app.screen.getByRole("button", { name: "Retitle Walden; or, Life in the Woods" }));
  await app.user.click(app.screen.getByRole("button", { name: "Retitle Walden Pond" }));
  expect(shelf()).toBe("Walden Pond");
  await eventually(() => expect(held).toHaveLength(1));

  await act(async () => held[0]!.reject(locked));
  // While the second is on its way, it is what the shelf shows.
  expect(shelf()).toBe("Walden Pond");
  await eventually(() => expect(held).toHaveLength(2));
  await act(async () => held[1]!.reject(locked));

  await eventually(() => expect(app.screen.getAllByRole("status")).toHaveLength(2));
  expect(shelf()).toBe("Walden");
});

test("a star refused after the store was read again leaves the store's star", async () => {
  const store = storeBook(row("Walden"));
  await app.render(<Shelf titles={[]} />);
  await app.screen.findByText("Walden");
  const held = heldCommits();

  await app.user.click(app.screen.getByRole("button", { name: "Toggle star" }));
  expect(shelf()).toBe("Walden ★");
  await eventually(() => expect(held).toHaveLength(1));
  // Starred on another device meanwhile.
  store.book = row("Walden", { starred: true });
  await act(async () => emitAppEvent("library-changed", {}, "system"));

  await act(async () => held[0]!.reject(locked));

  await app.screen.findByRole("status");
  // Read again, the book is the store's: starred.
  await eventually(() => expect(shelf()).toBe("Walden ★"));
});

/** Commits the test releases one by one; a released commit lands in the store's book. */
function heldStoreCommits(store: { book: LibraryBookRow }) {
  const held: Array<{ events: Array<{ type: string; payload: Record<string, unknown> }>; land: () => void }> = [];
  app.native.answer(
    "commit_events",
    (args: { events: Array<{ type: string; payload: Record<string, unknown> }> }) =>
      new Promise((resolve) =>
        held.push({
          events: args.events,
          land: () => {
            for (const { type, payload } of args.events) {
              if (type === "book.metadataEdited") {
                // The projection writes the edited title/author onto the row; `bookId` names the row.
                const { title, author } = payload as Partial<LibraryBookRow>;
                store.book = {
                  ...store.book,
                  ...(title === undefined ? {} : { title }),
                  ...(author === undefined ? {} : { author }),
                };
              }
              if (type === "book.starred") store.book = { ...store.book, starred: payload.starred === true };
            }
            resolve({ appended: args.events.length, applied: args.events.length });
          },
        }),
      ),
  );
  return held;
}

test("a retitle undone before the store kept it leaves the title the reader chose last", async () => {
  const store = storeBook(row("Walden"));
  await app.render(<Shelf titles={["Walden; or, Life in the Woods", "Walden"]} />);
  await app.screen.findByText("Walden");
  const held = heldStoreCommits(store);

  await app.user.click(app.screen.getByRole("button", { name: "Retitle Walden; or, Life in the Woods" }));
  await eventually(() => expect(held).toHaveLength(1));
  // Changed their mind while the store was still writing the first title.
  await app.user.click(app.screen.getByRole("button", { name: "Retitle Walden" }));
  expect(shelf()).toBe("Walden");

  await act(async () => held[0]!.land());
  // The second retitle is written after the first, from what the store then has.
  await eventually(() => expect(held).toHaveLength(2));
  const reads = app.native.callsTo("library_get_book").length;
  await act(async () => held[1]!.land());

  await eventually(() => expect(store.book.title).toBe("Walden"));
  await eventually(() => expect(app.native.callsTo("library_get_book").length).toBeGreaterThan(reads));
  expect(shelf()).toBe("Walden");
});

test("two quick stars are written in the order they were made", async () => {
  const store = storeBook(row("Walden"));
  await app.render(<Shelf titles={[]} />);
  await app.screen.findByText("Walden");
  // The two stars' reads of the book wait for the test; the store answers the later one first.
  const reads: Array<() => void> = [];
  app.native.answer("library_get_book", () =>
    reads.length < 2 ? new Promise((resolve) => reads.push(() => resolve(store.book))) : store.book,
  );
  const held = heldStoreCommits(store);

  await app.user.click(app.screen.getByRole("button", { name: "Toggle star" }));
  await app.user.click(app.screen.getByRole("button", { name: "Toggle star" }));
  expect(shelf()).toBe("Walden");
  const answered = new Set<() => void>();
  for (let landed = 0; landed < 2; landed++) {
    await eventually(() => expect(reads.length).toBeGreaterThan(landed));
    const read = reads.findLast((answer) => !answered.has(answer))!;
    answered.add(read);
    await act(async () => read());
    await eventually(() => expect(held.length).toBeGreaterThan(landed));
    await act(async () => held[landed]!.land());
  }

  expect(held.map((commit) => commit.events.map((event) => event.payload.starred))).toEqual([[true], [false]]);
  expect(store.book.starred).toBe(false);
  await eventually(() => expect(shelf()).toBe("Walden"));
});

/**
 * Editing the selected books together, over the library domain's batch edit
 * and its commit. Only the native store answers. What is left alone stays
 * each book's own, and one save is one commit.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { LibraryBook } from "@/features/library";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { eventually } from "@tests/helpers/eventually";
import { BooksEditDialog } from "./BooksEditDialog";

let app: AppDom;
let did: string[];
const rows = [
  libraryBookRow("emma", { title: "Emma", author: "Jane Austen", tags: ["Novels", "Regency"] }),
  libraryBookRow("persuasion", { title: "Persuasion", author: "Jane Austen", tags: ["novels"] }),
];
const books: LibraryBook[] = rows.map((row) => ({ ...row, coverUrl: null }));

beforeEach(async () => {
  app = await installAppDom();
  did = [];
  app.native
    .answer("library_list_tags", [])
    .answer("library_get_books", ({ ids }: { ids: string[] }) => rows.filter((row) => ids.includes(row.id)))
    // Every library change also reloads the app's reading time (state/ui.ts).
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("commit_events", (args: { events: unknown[] }) => ({
      appended: args.events.length,
      applied: args.events.length,
    }));
  await app.render(
    <BooksEditDialog books={books} open onClose={() => did.push("close")} onSaved={() => did.push("saved")} />,
  );
  expect(app.screen.getByRole("dialog", { name: "Edit 2 books" })).toBeDefined();
});
afterEach(() => app.cleanup());

const button = (name: string) => app.screen.getByRole<HTMLButtonElement>("button", { name });
const rating = () => app.screen.getByRole("slider", { name: "Rating" });
const commits = () =>
  (app.native.callsTo("commit_events") as { events: { type: string; payload: unknown }[] }[]).map((commit) =>
    commit.events.map(({ type, payload }) => [type, payload]),
  );

test("an edit that changes nothing can't be saved, and unrated is not a rating", async () => {
  expect(button("Save").disabled).toBe(true);
  expect(rating().getAttribute("aria-valuetext")).toBe("Not rated");
  const authors = app.screen.getByRole<HTMLInputElement>("textbox", { name: "Authors" });
  // What the books share is shown, not typed in.
  expect([authors.value, authors.placeholder]).toEqual(["", "Jane Austen"]);
  await app.user.type(authors, "x{Backspace}");
  expect(button("Save").disabled).toBe(true);
});

test("a rating goes on every book in one commit; keeping ratings takes it off the edit again", async () => {
  rating().focus();
  await app.user.keyboard("{End}");
  expect(rating().getAttribute("aria-valuetext")).toBe("5 stars");
  await app.user.click(button("Keep ratings"));
  expect(rating().getAttribute("aria-valuetext")).toBe("Not rated");
  expect(button("Save").disabled).toBe(true);

  await app.user.click(button("Clear ratings"));
  expect(app.screen.getByText("Every rating will be cleared.")).toBeDefined();
  rating().focus();
  await app.user.keyboard("{End}{ArrowLeft}");
  expect(app.screen.queryByText("Every rating will be cleared.")).toBeNull();
  await app.user.click(button("Save"));
  await eventually(() => expect(did).toEqual(["saved"]));
  expect(commits()).toEqual([
    [
      ["book.rated", { bookId: "emma", rating: 4.5 }],
      ["book.rated", { bookId: "persuasion", rating: 4.5 }],
    ],
  ]);
});

test("a tag the books carry is counted once however it is written, and taken off those that have it", async () => {
  const novels = app.screen.getByRole<HTMLInputElement>("checkbox", { name: "Novels (2/2)" });
  const regency = app.screen.getByRole<HTMLInputElement>("checkbox", { name: "Regency (1/2)" });
  await app.user.click(novels);
  await app.user.click(regency);
  await app.user.click(novels);
  expect([novels.checked, regency.checked]).toEqual([false, true]);
  await app.user.click(button("Save"));
  await eventually(() => expect(did).toEqual(["saved"]));
  const changes = commits().flat() as [string, { bookId: string; remove?: string[] }][];
  expect(changes.map(([type]) => type).every((type) => type === "book.tagsChanged")).toBe(true);
  expect(changes.find(([, payload]) => payload.bookId === "emma")![1]).toMatchObject({ remove: ["Regency"] });
});

test("an edit the store refuses stays in the dialog and says why; Cancel lets it go", async () => {
  app.native.fail("commit_events", "db/locked", "database is locked");
  await app.user.type(app.screen.getByRole("textbox", { name: "Publisher" }), "John Murray");
  await app.user.click(button("Save"));
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t edit the books");
  expect(toast.textContent).not.toContain("database is locked");
  expect(did).toEqual([]);
  expect(app.screen.getByRole<HTMLInputElement>("textbox", { name: "Publisher" }).value).toBe("John Murray");
  expect(button("Save").disabled).toBe(false);
  await app.user.click(button("Cancel"));
  expect(did).toEqual(["close"]);
  expect(app.screen.getByRole<HTMLInputElement>("textbox", { name: "Publisher" }).value).toBe("");
});

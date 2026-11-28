import { expect, test } from "bun:test";
import type { LibraryBook } from "../../library/lib/library-types";
import { booksEditOf, emptyBatchDraft, isEmptyBooksEdit, selectionTags, sharedValue } from "./books-edit";
import { mergeTarget } from "../components/TagManagerDialog";

const row = (patch: Partial<LibraryBook>) => ({ author: "", series: null, tags: [], ...patch }) as LibraryBook;

test("an untouched draft edits nothing", () => {
  expect(isEmptyBooksEdit(booksEditOf(emptyBatchDraft()))).toBe(true);
});

test("each field mode becomes its part of the edit, and blank text leaves the field alone", () => {
  const draft = emptyBatchDraft();
  draft.fields.authors = { kind: "set", value: " Frank Herbert， Brian Herbert " };
  draft.fields.series = { kind: "set", value: "   " };
  draft.fields.publisher = { kind: "clear" };
  draft.fields.language = { kind: "reset" };
  expect(booksEditOf(draft)).toEqual({
    fields: { authors: ["Frank Herbert", "Brian Herbert"], publisher: null },
    reset: ["language"],
  });
});

test("a tag both added and removed is added, and a rating of null clears every rating", () => {
  const draft = { ...emptyBatchDraft(), addTags: ["SF"], removeTags: ["sf", "Old"], rating: null };
  expect(booksEditOf(draft)).toEqual({ tags: { add: ["SF"], remove: ["Old"] }, rating: null });
});

test("the selection's tags count books by tag identity, most common first", () => {
  const tags = selectionTags([row({ tags: ["SF", "Classics"] }), row({ tags: ["sf"] }), row({ tags: [] })]);
  expect(tags).toEqual([
    { name: "SF", count: 2 },
    { name: "Classics", count: 1 },
  ]);
});

test("a shared author or series shows only when every book has the same one", () => {
  const dune = [row({ author: "Frank Herbert", series: "Dune" }), row({ author: "Frank Herbert", series: "Dune" })];
  expect(sharedValue(dune, "series")).toBe("Dune");
  expect(sharedValue([...dune, row({ author: "Frank Herbert", series: null })], "series")).toBeNull();
  expect(sharedValue(dune, "authors")).toBe("Frank Herbert");
  // Not on the shelf row: never guessed.
  expect(sharedValue(dune, "publisher")).toBeNull();
});

test("a rename merges only onto another tag's name, not onto its own in other letters", () => {
  const tags = [
    { name: "SF", bookCount: 3 },
    { name: "Science fiction", bookCount: 2 },
  ];
  // Spacing and letter case do not make a different tag.
  expect(mergeTarget(tags, "SF", "science  FICTION")?.name).toBe("Science fiction");
  expect(mergeTarget(tags, "SF", "sf")).toBeNull();
  expect(mergeTarget(tags, "SF", "Novels")).toBeNull();
});

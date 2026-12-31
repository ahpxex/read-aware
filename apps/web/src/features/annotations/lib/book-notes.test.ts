/** One book's notes as a document, from what the native side stores. */
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { bookQuestionThreads, booksWithQuestions } from "@/features/ai/runtime";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { i18n, initI18n } from "@/i18n";
import { bookNotesDocument, booksWithNotes } from "./book-notes";

const at = (minute: number) => `2026-12-01T10:0${minute}:00.000Z`;
const walden = libraryBookRow("walden", { title: "Walden: Life?", author: "Henry David Thoreau" });
const highlight = {
  id: "h1",
  bookId: "walden",
  type: "highlight",
  color: "yellow",
  cfiRange: "epubcfi(/6/2!/4/2,/1:0,/1:10)",
  chapterHref: "one.xhtml",
  text: "Simplify, simplify.",
  createdAt: at(1),
  updatedAt: at(1),
  revision: `ann1:${"1".repeat(64)}`,
};
const message = (id: string, role: string, content: string, seq: number, minute = seq) => ({
  conversationId: "walden",
  id,
  role,
  seq,
  content,
  createdAt: at(minute),
});

let native: NativeShell;
beforeAll(() => initI18n("en"));
beforeEach(() => {
  native = installNativeShell();
});
afterEach(async () => {
  native.restore();
  await i18n.changeLanguage("en");
});

const asked = [message("q", "user", "Why the woods?", 2), message("a", "assistant", "To live **deliberately**.", 3)];

test("a book's marks and questions, under its name, in the app's language", async () => {
  native
    .answer("library_get_book", walden)
    .answer("annotations_list", [highlight])
    .answer("ai_chat_book_threads", { messages: asked, marks: [] })
    // The book's file is not on this device: no chapters to stand under.
    .answer("get_blob_info", null);
  const read = async () => bookNotesDocument("walden", await bookQuestionThreads("walden"));
  const english = await read();
  expect(english).toMatchObject({
    bookId: "walden",
    title: "Walden: Life?",
    author: "Henry David Thoreau",
    filename: "Walden_ Life_.md",
    chapters: false,
    highlights: 1,
    notes: 0,
    questions: 1,
  });
  expect(english!.text).toBe(
    [
      "# Walden: Life?",
      "Henry David Thoreau",
      "> Simplify, simplify.",
      "**Question**: Why the woods?",
      "**AI answer**:",
      "To live **deliberately**.\n",
    ].join("\n\n"),
  );

  // Another language, or the store's own order, is the same notes.
  await i18n.changeLanguage("zh-Hans");
  const chinese = await read();
  expect(chinese!.text).toContain("**提问**");
  expect(chinese!.revision).toBe(english!.revision);

  native.answer("annotations_list", [{ ...highlight, text: "Simplify." }]);
  expect((await read())!.revision).not.toBe(english!.revision);
});

test("a book that has left the library has no document; one without notes has an empty one", async () => {
  native.answer("library_get_book", null);
  expect(await bookNotesDocument("walden", [])).toBeNull();
  native.answer("library_get_book", walden).answer("annotations_list", []);
  expect(await bookNotesDocument("walden", [])).toMatchObject({ highlights: 0, notes: 0, questions: 0 });
});

test("notes that cannot be read are a failure, not a book without notes", async () => {
  native.answer("library_get_book", walden).fail("annotations_list", "db/locked");
  await expect(bookNotesDocument("walden", [])).rejects.toMatchObject({ code: "db/locked" });
});

test("the books with something to write: marked or asked about, and still in the library", async () => {
  native
    .answer("library_load", [walden, libraryBookRow("asked"), libraryBookRow("untouched")])
    .answer("annotations_list", [highlight, { ...highlight, id: "h2", bookId: "gone" }])
    .answer("ai_chat_book_threads", {
      messages: [
        { ...message("q", "user", "Who is this?", 1), conversationId: "asked" },
        { ...message("a", "assistant", "Nobody.", 2), conversationId: "asked" },
      ],
      marks: [],
    });
  expect(await booksWithNotes(await booksWithQuestions())).toEqual(["walden", "asked"]);
  expect(await booksWithNotes([])).toEqual(["walden"]);
});

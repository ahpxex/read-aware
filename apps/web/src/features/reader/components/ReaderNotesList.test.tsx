/** The book's notes as its side panel lists them: what each row opens, renames and removes, and what a failed read says. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import { ERR_DB_LOCKED, type Bookmark } from "@read-aware/core";
import type { AnswerMarkEntry, Highlight, QuestionThread } from "@/features/annotations";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { ReaderBookmarks } from "./ReaderBookmarkList";
import { ReaderNotesList } from "./ReaderNotesList";

let app: AppDom;
let asked: unknown[];
beforeEach(async () => {
  app = await installAppDom();
  asked = [];
});
afterEach(() => app.cleanup());

const at = "2026-02-01T00:00:00Z";
const bookmark = {
  id: "mark",
  bookId: "dune",
  name: "The gom jabbar",
  kind: "location",
  target: { contentVersion: "v", fraction: 0.1 },
  chapterHref: "one.xhtml",
  createdAt: at,
  updatedAt: at,
} satisfies Bookmark;
const highlight = {
  id: "fear",
  bookId: "dune",
  type: "highlight",
  color: "yellow",
  cfiRange: "epubcfi(/6/4!/4/2)",
  chapterHref: "one.xhtml",
  text: "Fear is the mind-killer",
  createdAt: at,
  updatedAt: at,
} satisfies Highlight;
const thread = {
  type: "question",
  id: "spice",
  bookId: "dune",
  placeKey: "chapter:two.xhtml",
  cfiRange: null,
  chapterHref: "two.xhtml",
  text: "",
  question: "What is the spice?",
  answer: "A drug.",
  exchanges: [{ question: "What is the spice?", answer: "A drug." }],
  count: 2,
  createdAt: at,
  updatedAt: at,
  messageIds: [],
  searchText: "",
} satisfies QuestionThread;
const bookmarks = (over: Partial<ReaderBookmarks> = {}): ReaderBookmarks => ({
  bookmarks: [bookmark],
  failed: false,
  onOpen: ({ id }) => asked.push(["open bookmark", id]),
  onRename: async ({ id }, name) => {
    asked.push(["rename", id, name]);
    return true;
  },
  onRemove: ({ id }) => asked.push(["remove bookmark", id]),
  ...over,
});
const show = (props: Partial<ComponentProps<typeof ReaderNotesList>> = {}) =>
  app.render(
    <ReaderNotesList
      annotations={[highlight, thread]}
      tocEntries={[
        { href: "one.xhtml", label: "Beginnings" },
        { href: "two.xhtml", label: "Arrakis" },
      ]}
      onNavigate={(cfi) => asked.push(["go to", cfi])}
      onDelete={(id) => asked.push(["delete", id])}
      bookmarks={bookmarks()}
      questions={{
        onOpen: ({ id }) => asked.push(["open thread", id]),
        onDelete: ({ id }) => asked.push(["delete thread", id]),
      }}
      {...props}
    />,
  );
const button = (name: string | RegExp) => app.screen.getByRole("button", { name });

test("a row opens what it lists, and its own control removes it", async () => {
  await show();
  const text = app.document.body.textContent!;
  expect(text.indexOf("Beginnings")).toBeLessThan(text.indexOf("Fear is"));
  expect(text.indexOf("Fear is")).toBeLessThan(text.indexOf("Arrakis"));
  expect(text.indexOf("Arrakis")).toBeLessThan(text.indexOf("What is the spice?"));
  await app.user.click(button(/^The gom jabbar/));
  await app.user.click(button(/^“?Fear is/));
  await app.user.click(button(/^What is the spice/));
  await app.user.click(button("Delete 2 questions"));
  expect(asked).toEqual([
    ["open bookmark", "mark"],
    ["go to", highlight.cfiRange],
    ["open thread", "spice"],
    ["delete thread", "spice"],
  ]);
});

test("words marked in an answer are a mark of their own, under the question's chapter", async () => {
  const mark = {
    type: "answer-mark",
    id: "drug",
    thread,
    messageId: "a1",
    question: "What is the spice?",
    text: "A drug",
    color: "green",
    createdAt: at,
  } satisfies AnswerMarkEntry;
  await show({
    questions: {
      onOpen: () => {},
      onDelete: () => {},
      marks: [mark],
      onOpenMark: ({ id }) => asked.push(["open mark", id]),
      onDeleteMark: ({ id }) => asked.push(["delete mark", id]),
    },
  });
  const row = button(/^A drug/);
  const text = app.document.body.textContent!;
  expect(text.indexOf("Arrakis")).toBeLessThan(text.indexOf("A drugWhat is the spice?"));
  await app.user.click(row);
  await app.user.click(app.within(row.parentElement!).getByRole("button", { name: "Delete" }));
  expect(asked).toEqual([
    ["open mark", "drug"],
    ["delete mark", "drug"],
  ]);
});

/** Opens the bookmark's menu and picks `action`. */
async function bookmarkMenu(action: string) {
  await app.user.click(button("Actions for “The gom jabbar”"));
  await app.user.click(app.screen.getByRole("menuitem", { name: action }));
}
const field = () => app.screen.queryByRole<HTMLInputElement>("textbox", { name: "Bookmark name" });

test("a bookmark is renamed in place: Enter keeps the name, Escape and an empty one leave it", async () => {
  await show();
  await bookmarkMenu("Rename");
  expect(app.document.activeElement).toBe(field());
  await app.user.clear(field()!);
  await app.user.type(field()!, "  The box  {Enter}");
  expect(asked).toEqual([["rename", "mark", "The box"]]);
  expect(field() === null).toBe(true);
  await bookmarkMenu("Rename");
  expect(field()!.value).toBe("The gom jabbar");
  await app.user.type(field()!, " again{Escape}");
  await bookmarkMenu("Rename");
  await app.user.clear(field()!);
  await app.user.keyboard("{Enter}");
  expect(field() === null).toBe(true);
  expect(asked).toHaveLength(1);
  await bookmarkMenu("Delete");
  expect(asked.at(-1)).toEqual(["remove bookmark", "mark"]);
});

test("a rename that was refused keeps what was typed", async () => {
  await show({ bookmarks: bookmarks({ onRename: async () => false }) });
  await bookmarkMenu("Rename");
  await app.user.clear(field()!);
  await app.user.type(field()!, "The box{Enter}");
  expect(field()!.value).toBe("The box");
  expect(field()!.readOnly).toBe(false);
});

test("a book with nothing marked says how to start; one still loading does not", async () => {
  await show({ annotations: [], bookmarks: bookmarks({ bookmarks: [] }) });
  expect(app.document.body.textContent).toContain("No bookmarks, highlights or notes yet.");
  await show({ annotations: [], bookmarks: bookmarks({ bookmarks: null }), isLoading: true });
  expect(app.document.body.textContent).not.toContain("No bookmarks");
});

test("a list that could not be read says so beside what could, with a try again where one may help", async () => {
  await show({ loadFailed: true, loadErrorCode: ERR_DB_LOCKED, onRetryLoad: () => asked.push("again") });
  expect(app.screen.getAllByRole("alert")).toHaveLength(1);
  // The bookmarks were read; the annotations left over from before are not shown as current.
  expect(app.document.body.textContent).toContain("The gom jabbar");
  expect(app.document.body.textContent).not.toContain("Fear is the mind-killer");
  await app.user.click(button("Try again"));
  expect(asked).toEqual(["again"]);
  await show({ annotations: [], bookmarks: bookmarks({ bookmarks: null, failed: true }) });
  expect(app.screen.getByRole("alert").textContent).toContain("Bookmarks could not be loaded.");
  expect(app.document.body.textContent).not.toContain("No bookmarks, highlights or notes yet.");
});
